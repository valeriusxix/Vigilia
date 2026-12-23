// Signs requests to Coinbase's CDP facilitator (mainnet payments only, AGENT.md 9.2 and N8).
// A CDP key signs a short-lived JWT for each method and path. This does with Node's own crypto what
// @coinbase/cdp-sdk 1.65.0 does (checked against its auth/utils/jwt), so a server that holds a
// wallet key does not have to carry that SDK and its ~55 packages, one of which has a known flaw.
import { createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";
import type { FacilitatorConfig } from "@x402/core/server";

export const CDP_FACILITATOR_URL = "https://api.cdp.coinbase.com/platform/v2/x402";
const LIFETIME_SECONDS = 120;

interface SigningKey {
  alg: "EdDSA" | "ES256";
  key: KeyObject;
}

/** CDP hands out Ed25519 keys as base64 (32-byte seed, 32-byte public key) or EC P-256 keys as PEM. */
export function loadCdpKey(secret: string): SigningKey {
  if (secret.includes("-----BEGIN")) {
    // A PEM pasted into one environment variable often arrives with "\n" written out.
    const key = createPrivateKey(secret.replace(/\\n/g, "\n"));
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("CDP_API_KEY_SECRET must be an Ed25519 or P-256 key");
    return { alg: "ES256", key };
  }
  const raw = Buffer.from(secret, "base64");
  if (raw.length !== 64) throw new Error("CDP_API_KEY_SECRET must be an Ed25519 or P-256 key");
  return {
    alg: "EdDSA",
    key: createPrivateKey({
      format: "jwk",
      key: { kty: "OKP", crv: "Ed25519", d: raw.subarray(0, 32).toString("base64url"), x: raw.subarray(32).toString("base64url") },
    }),
  };
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

export function cdpJwt(keyId: string, { alg, key }: SigningKey, method: string, url: URL, nowSec = Math.floor(Date.now() / 1000)): string {
  const head = { alg, kid: keyId, typ: "JWT", nonce: randomBytes(16).toString("hex") };
  const claims = { sub: keyId, iss: "cdp", uris: [`${method} ${url.host}${url.pathname}`], iat: nowSec, nbf: nowSec, exp: nowSec + LIFETIME_SECONDS };
  const body = `${b64(head)}.${b64(claims)}`;
  const signature = sign(alg === "ES256" ? "sha256" : null, Buffer.from(body), alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key);
  return `${body}.${signature.toString("base64url")}`;
}

export function cdpFacilitator(keyId: string, secret: string): FacilitatorConfig {
  const key = loadCdpKey(secret); // fails at startup, not on the first payment
  const auth = (method: string, path: string) => ({ Authorization: `Bearer ${cdpJwt(keyId, key, method, new URL(`${CDP_FACILITATOR_URL}${path}`))}` });
  return {
    url: CDP_FACILITATOR_URL,
    createAuthHeaders: async () => ({ verify: auth("POST", "/verify"), settle: auth("POST", "/settle"), supported: auth("GET", "/supported") }),
  };
}
