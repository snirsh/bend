import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";

/** Where the browser says the ceremony ran. The server compares both with its BEND_ORIGIN and BEND_RP_ID. */
export type Ceremony = { readonly origin: string; readonly rpId: string };

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

const sha256 = (data: Uint8Array | string): Buffer => createHash("sha256").update(data).digest();
const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const u32 = (n: number): Buffer => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(n);
  return out;
};
const clientData = (type: string, challenge: string, origin: string): Buffer => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

type Credential = { readonly rpId: string; readonly rawId: Buffer; readonly id: string; readonly privateKey: KeyObject; readonly cose: Uint8Array; counter: number };

/** A new P-256 key pair and credential id. */
const credential = (rpId: string): Credential => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const cose = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2], // kty: EC2
      [3, -7], // alg: ES256
      [-1, 1], // crv: P-256
      [-2, Buffer.from(x!, "base64url")],
      [-3, Buffer.from(y!, "base64url")],
    ]),
  );
  const rawId = randomBytes(16);
  return { rpId, rawId, id: b64url(rawId), privateKey, cose, counter: 0 };
};

type RegistrationOptions = { readonly challenge: string; readonly user?: { readonly id: string } };
type LoginOptions = { readonly challenge: string; readonly allowCredentials?: readonly { readonly id: string }[] };

/**
 * An in-memory device with "none" attestation that answers the server's options the way a browser would, so
 * register and login run through the real @simplewebauthn/server verification. Each registration makes a new P-256
 * passkey, kept per RP id and user handle; like a real authenticator, it replaces the one already kept for the same
 * pair. A login signs with a kept passkey the options allow. Failing that it sends its newest passkey, as a client
 * may send any it has, and before any registration that is a passkey no server knows. `id` is the newest passkey's.
 * Set `verifies` to false for a key that only checks presence (no PIN or biometric).
 */
export const softAuthenticator = () => {
  const kept = new Map<string, Credential>();
  let newest = credential("");

  const key = {
    get id(): string {
      return newest.id;
    },
    verifies: true,
    register: (options: RegistrationOptions, { origin, rpId }: Ceremony) => {
      newest = credential(rpId);
      kept.set(JSON.stringify([rpId, options.user?.id ?? ""]), newest);
      const attested = Buffer.concat([Buffer.alloc(16), Buffer.from([0, newest.rawId.length]), newest.rawId, newest.cose]);
      const authData = Buffer.concat([sha256(rpId), Buffer.from([UP | (key.verifies ? UV : 0) | AT]), u32(newest.counter), attested]);
      const attestationObject = isoCBOR.encode(
        new Map<string, string | Uint8Array | Map<string, never>>([
          ["fmt", "none"],
          ["attStmt", new Map<string, never>()],
          ["authData", authData],
        ]),
      );
      return {
        id: newest.id,
        rawId: newest.id,
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(clientData("webauthn.create", options.challenge, origin)),
          attestationObject: b64url(attestationObject),
          transports: ["internal"],
        },
      };
    },
    /** Signs with the counter one above the passkey's last, or `nextCounter` (0 for passkeys that never count). */
    login: (options: LoginOptions, { origin, rpId }: Ceremony, nextCounter?: number) => {
      const allowed = new Set(options.allowCredentials?.map((c) => c.id));
      const used = [...kept.values()].find((c) => c.rpId === rpId && allowed.has(c.id)) ?? newest;
      used.counter = nextCounter ?? used.counter + 1;
      const authData = Buffer.concat([sha256(rpId), Buffer.from([UP | (key.verifies ? UV : 0)]), u32(used.counter)]);
      const data = clientData("webauthn.get", options.challenge, origin);
      const signature = sign("sha256", Buffer.concat([authData, sha256(data)]), { key: used.privateKey, dsaEncoding: "der" });
      return {
        id: used.id,
        rawId: used.id,
        type: "public-key",
        clientExtensionResults: {},
        response: { clientDataJSON: b64url(data), authenticatorData: b64url(authData), signature: b64url(signature) },
      };
    },
  };
  return key;
};

export type SoftAuthenticator = ReturnType<typeof softAuthenticator>;
