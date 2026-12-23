import {
  Box3,
  BoxGeometry,
  CylinderGeometry,
  DirectionalLight,
  HemisphereLight,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshPhongMaterial,
  OrthographicCamera,
  Scene,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  type BufferGeometry,
} from "three";
import type { Skeleton, Vec3 } from "../../moves/skeleton.ts";
import type { Movement } from "./movement.ts";
import { equipment, offset, between } from "./equipment.ts";

const radians = (degrees: number) => (degrees * Math.PI) / 180;
const up = new Vector3(0, 1, 0);
// Each pair is dark / light. The darker insert separates adjoining shells at small sizes.
const colors = {
  body: [0xe4e5df, 0x949997],
  inset: [0x565d60, 0x454b50],
  lime: [0xc8f031, 0x79ad12],
  steel: [0xa7b2b9, 0x727c87],
  pad: [0x42484e, 0x343a41],
  frame: [0x686f73, 0x626971],
} as const;
type Finish = keyof typeof colors;

function rig(scene: Scene) {
  const lathe = (rings: [number, number][]) =>
    new LatheGeometry(
      rings.map(([r, y]) => new Vector2(r, y)),
      20,
    );
  const sphere = new SphereGeometry(1, 20, 14);
  const cube = new BoxGeometry();
  const cylinder = new CylinderGeometry(1, 1, 1, 20);
  // The proximal end is at -0.5. Round each cap into the joint and taper toward the wrist or knee.
  const limb = lathe([
    [0, -0.5],
    [0.62, -0.48],
    [0.9, -0.4],
    [1, -0.23],
    [0.98, -0.08],
    [0.8, 0.22],
    [0.63, 0.44],
    [0.5, 0.49],
    [0, 0.5],
  ]);
  const trunk = lathe([
    [0, -0.5],
    [0.78, -0.47],
    [0.73, -0.27],
    [0.74, -0.12],
    [0.94, 0.14],
    [1, 0.31],
    [0.95, 0.41],
    [0.6, 0.48],
    [0, 0.5],
  ]);
  const skull = lathe([
    [0, -0.5],
    [0.48, -0.46],
    [0.76, -0.31],
    [0.97, -0.06],
    [1, 0.15],
    [0.92, 0.3],
    [0.74, 0.42],
    [0.46, 0.48],
    [0, 0.5],
  ]);
  const materials = new Map<Finish, MeshPhongMaterial>();
  const retheme = () => {
    const theme = matchMedia("(prefers-color-scheme: light)").matches ? 1 : 0;
    for (const [finish, material] of materials) material.color.setHex(colors[finish][theme]);
  };
  // A move has fixed topology. Allocate each mesh once, then replay its transforms in order.
  const meshes: Mesh[] = [];
  let index = 0;
  function part(shape: BufferGeometry, finish: Finish, at: Vec3, x: number, y: number, z: number) {
    let mesh = meshes[index++];
    if (!mesh) {
      let material = materials.get(finish);
      if (!material) {
        material = new MeshPhongMaterial({ shininess: finish === "steel" ? 65 : 22, specular: finish === "steel" ? 0x555555 : 0x191919 });
        materials.set(finish, material);
      }
      mesh = new Mesh(shape, material);
      scene.add(mesh);
      meshes.push(mesh);
    }
    mesh.position.set(...at);
    mesh.scale.set(x, y, z);
    return mesh;
  }
  const direction = new Vector3();
  function span(shape: BufferGeometry, a: Vec3, b: Vec3, r: number, finish: Finish, width = r) {
    direction.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const mesh = part(shape, finish, between(a, b, 0.5), r, direction.length(), width);
    mesh.quaternion.setFromUnitVectors(up, direction.normalize());
  }
  const rod = (a: Vec3, b: Vec3, r: number, finish: Finish = "steel") => span(cylinder, a, b, r, finish);
  const box = (at: Vec3, size: Vec3, finish: Finish = "frame", tilt = 0) => {
    part(cube, finish, at, ...size).rotation.z = radians(tilt);
  };
  const ball = (at: Vec3, r: number, finish: Finish = "body", y = r, z = r, tilt = 0) => {
    part(sphere, finish, at, r, y, z).rotation.z = radians(tilt);
  };
  function pose(move: Movement, s: Skeleton) {
    index = 0;
    const { id } = move;
    const { pelvis, head, neck, angles } = s;
    const angle = radians(angles.trunk);
    const torso = (along: number, front = 0, z = 0): Vec3 =>
      offset(pelvis, along * Math.sin(angle) + front * Math.cos(angle), along * Math.cos(angle) - front * Math.sin(angle), z);
    const press = ["bench-press", "flies", "cable-flies"].includes(id);
    const pull = ["close-grip-lat-pulldown", "close-grip-row", "chest-supported-row"].includes(id);
    const curl = id === "ez-curl" || id === "preacher-curls";
    const delts = id === "lat-raises" || id === "shoulder-press";
    ball(torso(4), 11.2, id === "hips-superset" ? "lime" : "inset", 11, 17, -angles.trunk);
    span(trunk, torso(8), torso(58), 10, "body", 19);
    ball(torso(13), 8.7, "inset", 4, 14.7, -angles.trunk);
    span(cylinder, torso(52), between(neck, head, 0.42), 5.8, "inset");
    const h = radians(angles.head);
    part(skull, "body", offset(head, 2 * Math.cos(h), -2 * Math.sin(h)), 8.55, 23.7, 8.1).rotation.z = -h;
    for (const side of [1, -1]) {
      const { hip, knee, ankle, heel, toe, shoulder, elbow, wrist, grip } = side === 1 ? s.near : s.far;
      if (press || pull) ball(torso(42, 9.5, side * 8), 4.9, press ? "lime" : "body", 8, 9.5, -angles.trunk);
      if (pull) ball(torso(40, -5, side * 10), 5, "lime", 13, 8, -angles.trunk);
      span(limb, torso(56), shoulder, 6.8, id === "shrugs" ? "lime" : "body");
      ball(shoulder, 8.2, delts ? "lime" : "body");
      const triceps = id === "overhead-triceps" || (id === "cable-kickback" && side === 1);
      span(limb, shoulder, elbow, 6.8, triceps || curl ? "lime" : "body");
      ball(elbow, 4.7, "inset");
      span(limb, elbow, wrist, 5.3, "body");
      span(cylinder, wrist, grip, 3.5, "inset");
      ball(grip, 5.3, "body", 5.8, 4.6);
      const quads = id === "smith-squat" || id === "leg-extensions";
      const hamstrings = id === "leg-curl" || id === "romanian-deadlift";
      span(limb, hip, knee, 9.6, "body", 8.6);
      if (quads || hamstrings) {
        const mid = between(hip, knee, 0.46);
        const a = Math.atan2(knee[0] - hip[0], hip[1] - knee[1]);
        const d = quads ? 6 : -6;
        ball(offset(mid, d * Math.cos(a), d * Math.sin(a)), 4, "lime", 15, 6, (a * 180) / Math.PI);
      }
      ball(knee, 6.1, "inset");
      span(limb, knee, ankle, 6.5, id === "calf-raises" ? "lime" : "body");
      ball(ankle, 4.3, "inset");
      const foot = radians(angles.foot);
      const sole = (v: Vec3) => offset(v, 3 * Math.cos(foot), -3 * Math.sin(foot));
      span(limb, sole(heel), sole(toe), 4.4, "body", 5.5);
    }
    equipment(move, s, { rod, box, ball });
  }
  return {
    meshes,
    pose,
    retheme,
    dispose() {
      for (const geometry of [sphere, cube, cylinder, limb, trunk, skull]) geometry.dispose();
      for (const material of materials.values()) material.dispose();
    },
  };
}

export type Props3D = {
  rod: (a: Vec3, b: Vec3, r: number, finish?: Finish) => void;
  box: (at: Vec3, size: Vec3, finish?: Finish, tilt?: number) => void;
  ball: (at: Vec3, r: number, finish?: Finish, y?: number, z?: number, tilt?: number) => void;
};

// Fit the union in camera space once. The camera stays fixed through the entire rep.
function frame(move: Movement, model: ReturnType<typeof rig>) {
  const yaw = radians(move.yaw),
    pitch = radians(move.elevation);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 1, 1200);
  camera.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(500);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const bounds = new Box3(),
    box = new Box3(),
    matrix = new Matrix4();
  for (let i = 0; i < 12; i++) {
    model.pose(move, move.sample(i / 12));
    for (const mesh of model.meshes) {
      mesh.updateMatrix();
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      matrix.multiplyMatrices(camera.matrixWorldInverse, mesh.matrix);
      bounds.union(box.copy(mesh.geometry.boundingBox!).applyMatrix4(matrix));
    }
  }
  const center = bounds.getCenter(new Vector3()),
    size = bounds.getSize(new Vector3());
  const half = Math.max(size.x, size.y) * 0.535;
  camera.left = center.x - half;
  camera.right = center.x + half;
  camera.top = center.y + half;
  camera.bottom = center.y - half;
  camera.updateProjectionMatrix();
  return camera;
}

export function mountLoop(canvas: HTMLCanvasElement, move: Movement) {
  const context = canvas.getContext("webgl2", { alpha: true, antialias: true });
  if (!context) return;
  const renderer = new WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  const scene = new Scene();
  const model = rig(scene);
  const camera = frame(move, model);
  const key = new DirectionalLight(0xfff9ec, 2.2);
  key.position.set(-3, 5, 4).applyQuaternion(camera.quaternion);
  const rim = new DirectionalLight(0xe1eeff, 2.6);
  rim.position.set(3, 2, -4).applyQuaternion(camera.quaternion);
  scene.add(key, rim, new HemisphereLight(0xffffff, 0xa2a5ae, 1.55));
  model.retheme();
  return {
    resize(width: number) {
      const size = Math.round(width * Math.min(devicePixelRatio, 2));
      renderer.setSize(size, size, false);
    },
    draw(t: number) {
      model.pose(move, move.sample(t));
      renderer.render(scene, camera);
    },
    retheme: model.retheme,
    dispose() {
      model.dispose();
      renderer.dispose();
      if (!context.isContextLost()) renderer.forceContextLoss();
    },
  };
}
