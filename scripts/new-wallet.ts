// Makes a fresh test wallet and prints it once, on this screen only. Nothing is saved.
// For Base Sepolia only (AGENT.md N7, N8): never send real funds to a wallet made here.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const label = process.argv[2] ?? "test wallet";
const key = generatePrivateKey();
const { address } = privateKeyToAccount(key);

console.log(`\n${label} (Base Sepolia only)\n`);
console.log(`  address      ${address}`);
console.log(`  private key  ${key}`);
console.log(`\nCopy the key into your password manager now. It is not saved anywhere,`);
console.log(`and nobody, Claude included, should ever be sent it in a chat.\n`);
