// The samples are put together here, so this file doesn't set the check off itself.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { secretsIn } from "./check-secrets.mjs";

const hex = createHash("sha256").update("not a real key").digest("hex");
const word = randomBytes(24).toString("base64url");

test("finds keys in the shapes this project uses", () => {
  assert.equal(secretsIn(`ATTESTER_${"PRIVATE_KEY"}=0x${hex}`).length, 2);
  assert.equal(secretsIn(`const ${"privateKey"} = "0x${hex}";`).length, 1);
  assert.equal(secretsIn(`"${"private_key"}": "${hex}"`).length, 1);
  assert.equal(secretsIn(`ANTHROPIC_${"AUTH_TOKEN"}=${word}`).length, 1);
  assert.equal(secretsIn(`key: ${"sk-"}ant-${word}`).length, 1);
  assert.equal(secretsIn(`https://base.g.${"alchemy"}.com/v2/${word}`).length, 1);
  assert.equal(secretsIn(`-----BEGIN ${"PRIVATE KEY"}-----\\n${Buffer.from(hex).toString("base64")}`).length, 1);
});

test("leaves hashes, addresses, stand-ins and empty settings alone", () => {
  for (const line of [
    `responseHash: "0x${hex}"`,
    `"txHash": "0x${hex}"`,
    `ledger 0x${hex.slice(0, 40)}`,
    `${"ATTESTER_PRIVATE_KEY"}=`,
    `${"DEMO_PRIVATE_KEY"}=0x…`,
    `${"ATTESTER_PRIVATE_KEY"}=0x${"2".repeat(64)}`,
    `${"ANTHROPIC_API_KEY"}=$KEY_FROM_ELSEWHERE`,
    "https://mainnet.base.org",
  ])
    assert.deepEqual(secretsIn(line), [], line);
});
