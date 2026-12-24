// A missing or mistyped setting stops the start-up; it never quietly turns a protection off.
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { HttpRequestError } from "viem";
import { describe, expect, it } from "vitest";
import { CDP_FACILITATOR_URL, cdpFacilitator, cdpJwt, loadCdpKey } from "../src/cdpAuth";
import { loadEnv } from "../src/env";
import { safeError, scrub } from "../src/safeError";
import { facilitatorConfig, TESTNET_FACILITATOR_URL } from "../src/x402";

const addr = (c: string) => `0x${c.repeat(40)}`;
const good = { X402_PAY_TO: addr("1"), ATTESTER_PRIVATE_KEY: `0x${"2".repeat(64)}`, LEDGER_ADDRESS: addr("3") };

describe("start-up settings", () => {
  it("starts with payments and the ledger set", () => {
    const env = loadEnv(good);
    expect(env.notes).toEqual([]);
    expect(env).toMatchObject({ NETWORK_MODE: "testnet", TRUST_PROXY_HOPS: 1, ADVISE_DAILY_LIMIT: 100, ADVISE_DAILY_LIMIT_PER_WALLET: 20 });
  });

  it("won't start without a receiving address unless free answers were asked for, and never in production", () => {
    const { X402_PAY_TO: _p, ...rest } = good;
    expect(() => loadEnv(rest)).toThrow(/X402_PAY_TO is not set/);
    expect(() => loadEnv({ ...rest, X402_PAY_TO: "" })).toThrow(/X402_PAY_TO is not set/);
    expect(loadEnv({ ...rest, ALLOW_UNPAID: "1" }).X402_PAY_TO).toBeUndefined();
    expect(() => loadEnv({ ...rest, ALLOW_UNPAID: "1", NODE_ENV: "production" })).toThrow(/ALLOW_UNPAID/);
    expect(() => loadEnv({ ...rest, ALLOW_UNPAID: "no" })).toThrow(/X402_PAY_TO is not set/);
    expect(loadEnv({ ...good, ALLOW_UNPAID: "1" }).notes[0]).toMatch(/payments are on/);
  });

  it("won't start with half a ledger, or none unless that was asked for", () => {
    expect(() => loadEnv({ ...good, LEDGER_ADDRESS: "" })).toThrow(/LEDGER_ADDRESS is missing/);
    expect(() => loadEnv({ ...good, ATTESTER_PRIVATE_KEY: "" })).toThrow(/ATTESTER_PRIVATE_KEY is missing/);
    expect(() => loadEnv({ X402_PAY_TO: good.X402_PAY_TO })).toThrow(/ALLOW_NO_LEDGER/);
    expect(() => loadEnv({ X402_PAY_TO: good.X402_PAY_TO, ALLOW_NO_LEDGER: "true" })).not.toThrow();
  });

  it("names a mistyped own wallet instead of counting it as a customer", () => {
    expect(() => loadEnv({ ...good, OWN_WALLETS: `${addr("a")}, 0x123` })).toThrow(/entry 2/);
    expect([...loadEnv({ ...good, OWN_WALLETS: `${addr("A")},` }).ownWallets]).toEqual([addr("a")]);
  });

  it("takes outside addresses over https only", () => {
    for (const name of ["BASE_MAINNET_RPC_URL", "BASE_SEPOLIA_RPC_URL", "BASE_TOKENIZED_STOCKS_API", "ANTHROPIC_BASE_URL", "X402_FACILITATOR_URL"]) {
      expect(() => loadEnv({ ...good, [name]: "http://example.com" }), name).toThrow(name);
      expect(() => loadEnv({ ...good, [name]: "https://example.com" }), name).not.toThrow();
    }
    expect(() => loadEnv({ ...good, BASE_SEPOLIA_RPC_URL: "http://localhost:8545" })).not.toThrow();
  });

  it("never prints a setting's value when it refuses it", () => {
    const secret = `0x${"9".repeat(63)}`; // one digit short
    expect(() => loadEnv({ ...good, ATTESTER_PRIVATE_KEY: secret })).toThrow(/ATTESTER_PRIVATE_KEY/);
    try {
      loadEnv({ ...good, ATTESTER_PRIVATE_KEY: secret });
    } catch (err) {
      expect(String(err)).not.toContain(secret);
    }
  });

  it("counts callers by one proxy hop at most, and an empty count means the default", () => {
    const env = loadEnv({ ...good, TRUST_PROXY_HOPS: "3", ADVISE_DAILY_LIMIT: "" });
    expect(env.TRUST_PROXY_HOPS).toBe(1);
    expect(env.ADVISE_DAILY_LIMIT).toBe(100);
    expect(env.notes[0]).toMatch(/TRUST_PROXY_HOPS/);
    expect(loadEnv({ ...good, TRUST_PROXY_HOPS: "0" }).TRUST_PROXY_HOPS).toBe(0);
  });
});

describe("which payment service may say who has paid", () => {
  it("only the known one for each network", () => {
    expect(facilitatorConfig({ network: "eip155:84532" })).toEqual({ url: TESTNET_FACILITATOR_URL });
    expect(facilitatorConfig({ network: "eip155:84532", url: `${TESTNET_FACILITATOR_URL}/` })).toEqual({ url: TESTNET_FACILITATOR_URL });
    expect(() => facilitatorConfig({ network: "eip155:84532", url: "https://pay.example" })).toThrow(/not a known payment service/);
    expect(() => facilitatorConfig({ network: "eip155:8453", url: TESTNET_FACILITATOR_URL })).toThrow(/not a known payment service/);
    expect(() => facilitatorConfig({ network: "eip155:8453" })).toThrow(/CDP_API_KEY_ID/);
  });
});

describe("signing in to Coinbase's payment service", () => {
  const part = (jwt: string, i: number) => JSON.parse(Buffer.from(jwt.split(".")[i]!, "base64url").toString()) as Record<string, unknown>;
  const url = new URL(`${CDP_FACILITATOR_URL}/verify`);

  it("signs one method and path for two minutes with an Ed25519 key", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const jwk = privateKey.export({ format: "jwk" });
    const secret = Buffer.concat([Buffer.from(jwk.d!, "base64url"), Buffer.from(jwk.x!, "base64url")]).toString("base64");
    const jwt = cdpJwt("key-id", loadCdpKey(secret), "POST", url, 1000);
    expect(part(jwt, 0)).toMatchObject({ alg: "EdDSA", kid: "key-id", typ: "JWT" });
    expect(part(jwt, 1)).toEqual({ sub: "key-id", iss: "cdp", uris: ["POST api.cdp.coinbase.com/platform/v2/x402/verify"], iat: 1000, nbf: 1000, exp: 1120 });
    const [h, c, sig] = jwt.split(".") as [string, string, string];
    expect(verify(null, Buffer.from(`${h}.${c}`), publicKey, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("takes a P-256 key as PEM, also with its line breaks written out", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ format: "pem", type: "sec1" }).toString();
    const jwt = cdpJwt("k", loadCdpKey(pem.replace(/\n/g, "\\n")), "GET", url);
    const [h, c, sig] = jwt.split(".") as [string, string, string];
    expect(part(jwt, 0).alg).toBe("ES256");
    expect(verify("sha256", Buffer.from(`${h}.${c}`), { key: createPublicKey(privateKey), dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("gives each call its own token and refuses a key it can't use at start-up", async () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const config = cdpFacilitator("k", privateKey.export({ format: "pem", type: "pkcs8" }).toString());
    const auth = (await config.createAuthHeaders!()) as unknown as Record<"verify" | "settle" | "supported", { Authorization: string }>;
    expect(new Set([auth.verify.Authorization, auth.settle.Authorization, auth.supported.Authorization]).size).toBe(3);
    expect(() => cdpFacilitator("k", "bm90IGEga2V5")).toThrow(/CDP_API_KEY_SECRET/);
    const { privateKey: p384 } = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
    expect(() => loadCdpKey(p384.export({ format: "pem", type: "pkcs8" }).toString())).toThrow(/CDP_API_KEY_SECRET/);
  });
});

describe("errors that are fit to log", () => {
  it("keeps the host and drops everything that can hold a key", () => {
    const line = scrub("GET https://user:pw@rpc.example.com/v2/abcdef123?apikey=zzz failed, wss://ws.example.com/k/secret2 too");
    expect(line).toBe("GET [rpc.example.com] failed, [ws.example.com] too");
    expect(scrub("Authorization: Bearer abc.def.ghi rejected")).not.toContain("abc.def");
    expect(scrub("bad key sk-ant-REDACTED")).not.toContain("REDACTED");
  });

  it("uses viem's short message, which leaves out the request address", () => {
    const err = new HttpRequestError({ url: "https://base.example/v2/SECRETKEY", status: 429, body: {}, details: "Too Many Requests" });
    const out = safeError(err);
    expect(out).not.toContain("SECRETKEY");
    expect(out).toMatch(/HttpRequestError/);
    expect(safeError("x".repeat(1000)).length).toBeLessThanOrEqual(300);
    expect(safeError(undefined)).toBe("undefined");
  });
});
