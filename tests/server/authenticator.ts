import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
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

/**
 * An in-memory P-256 passkey with "none" attestation that answers the server's options the way a browser would,
 * so register and login run through the real @simplewebauthn/server verification. Set `verifies` to false for a key
 * that only checks presence (no PIN or biometric).
 */
export const softAuthenticator = () => {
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
  const id = b64url(rawId);
  let counter = 0;

  const key = {
    id,
    verifies: true,
    register: (options: { readonly challenge: string }, { origin, rpId }: Ceremony) => {
      const attested = Buffer.concat([Buffer.alloc(16), Buffer.from([0, rawId.length]), rawId, cose]);
      const authData = Buffer.concat([sha256(rpId), Buffer.from([UP | (key.verifies ? UV : 0) | AT]), u32(counter), attested]);
      const attestationObject = isoCBOR.encode(
        new Map<string, string | Uint8Array | Map<string, never>>([
          ["fmt", "none"],
          ["attStmt", new Map<string, never>()],
          ["authData", authData],
        ]),
      );
      return {
        id,
        rawId: id,
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(clientData("webauthn.create", options.challenge, origin)),
          attestationObject: b64url(attestationObject),
          transports: ["internal"],
        },
      };
    },
    /** Signs with the counter one above the last, or `nextCounter` (0 for passkeys that never count). */
    login: (options: { readonly challenge: string }, { origin, rpId }: Ceremony, nextCounter = counter + 1) => {
      counter = nextCounter;
      const authData = Buffer.concat([sha256(rpId), Buffer.from([UP | (key.verifies ? UV : 0)]), u32(counter)]);
      const data = clientData("webauthn.get", options.challenge, origin);
      const signature = sign("sha256", Buffer.concat([authData, sha256(data)]), { key: privateKey, dsaEncoding: "der" });
      return {
        id,
        rawId: id,
        type: "public-key",
        clientExtensionResults: {},
        response: { clientDataJSON: b64url(data), authenticatorData: b64url(authData), signature: b64url(signature) },
      };
    },
  };
  return key;
};

export type SoftAuthenticator = ReturnType<typeof softAuthenticator>;
