// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WebAuthn for tests: a software authenticator (ES256, "none" attestation), as a browser's passkey answers
// navigator.credentials.create() and get().

import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

/** CBOR (RFC 8949) for the few types WebAuthn needs: maps, text and byte strings, integers. */
export function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
    throw new Error("cbor: too long");
  };
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error(`cbor: ${typeof v}`);
}

export const b64u = (b: Buffer) => b.toString("base64url");
export const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();

export class Authenticator {
  /** The site's origin (clientDataJSON's). */
  readonly origin: string;
  constructor(origin: string) {
    this.origin = origin;
  }

  readonly keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  readonly credentialId = randomBytes(16);
  counter = 0;

  /** navigator.credentials.create() for @a options (better-auth's registration options). */
  create(options: { challenge: string; rp: { id: string } }) {
    const cose = this.coseKey();
    const idLen = Buffer.from([this.credentialId.length >> 8, this.credentialId.length & 255]);
    const authData = Buffer.concat([sha256(options.rp.id), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), idLen, this.credentialId, cose]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: this.origin, crossOrigin: false }));
    return {
      id: b64u(this.credentialId),
      rawId: b64u(this.credentialId),
      type: "public-key",
      response: {
        clientDataJSON: b64u(clientData),
        attestationObject: b64u(cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]))),
        transports: ["internal"],
      },
      clientExtensionResults: {},
    };
  }

  /** The public key, COSE-encoded (EC2, ES256): what a server keeps for the passkey. */
  coseKey(): Buffer {
    const jwk = this.keys.publicKey.export({ format: "jwk" });
    return cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
  }

  /** navigator.credentials.get() for @a options. */
  get(options: { challenge: string; rpId?: string }, rpId: string) {
    this.counter++;
    const authData = Buffer.concat([sha256(options.rpId ?? rpId), Buffer.from([0x05]), Buffer.from([0, 0, 0, this.counter])]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin: this.origin, crossOrigin: false }));
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientData)]), this.keys.privateKey);
    return {
      id: b64u(this.credentialId),
      rawId: b64u(this.credentialId),
      type: "public-key",
      response: { authenticatorData: b64u(authData), clientDataJSON: b64u(clientData), signature: b64u(signature) },
      clientExtensionResults: {},
    };
  }
}
