// ABI for contracts/src/VigiliaLedger.sol. Kept by hand so the web bundle doesn't depend on
// Foundry output; apps/api/test/ledgerAbi.test.ts checks it against the Solidity source.
const attestationTuple = {
  type: "tuple",
  components: [
    { name: "requestId", type: "bytes32" },
    { name: "responseHash", type: "bytes32" },
    { name: "token", type: "address" },
    { name: "feedUpdatedAt", type: "uint64" },
    { name: "feedAnswer", type: "int256" },
    { name: "status", type: "uint8" },
    { name: "band", type: "uint8" },
    { name: "route", type: "uint8" },
  ],
} as const;

export const vigiliaLedgerAbi = [
  { type: "function", name: "attest", stateMutability: "nonpayable", inputs: [{ ...attestationTuple, name: "a" }], outputs: [] },
  {
    type: "function",
    name: "attestBatch",
    stateMutability: "nonpayable",
    inputs: [{ ...attestationTuple, type: "tuple[]", name: "items" }],
    outputs: [],
  },
  {
    type: "function",
    name: "setAttester",
    stateMutability: "nonpayable",
    inputs: [
      { name: "attester", type: "address" },
      { name: "allowed", type: "bool" },
    ],
    outputs: [],
  },
  { type: "function", name: "attestedAt", stateMutability: "view", inputs: [{ name: "requestId", type: "bytes32" }], outputs: [{ type: "uint64" }] },
  { type: "function", name: "isAttester", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "MAX_BATCH", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "MAX_ROUTE", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  {
    type: "event",
    name: "Attested",
    inputs: [
      { name: "requestId", type: "bytes32", indexed: true },
      { name: "token", type: "address", indexed: true },
      { name: "responseHash", type: "bytes32", indexed: false },
      { name: "feedUpdatedAt", type: "uint64", indexed: false },
      { name: "feedAnswer", type: "int256", indexed: false },
      { name: "status", type: "uint8", indexed: false },
      { name: "band", type: "uint8", indexed: false },
      { name: "route", type: "uint8", indexed: false },
      { name: "attestedAt", type: "uint64", indexed: false },
    ],
  },
  { type: "event", name: "AttesterSet", inputs: [{ name: "attester", type: "address", indexed: true }, { name: "allowed", type: "bool", indexed: false }] },
  { type: "error", name: "NotAttester", inputs: [] },
  { type: "error", name: "AlreadyAttested", inputs: [{ name: "requestId", type: "bytes32" }] },
  { type: "error", name: "EmptyBatch", inputs: [] },
  { type: "error", name: "BatchTooLarge", inputs: [{ name: "size", type: "uint256" }] },
  { type: "error", name: "ZeroRequestId", inputs: [] },
  { type: "error", name: "ZeroToken", inputs: [] },
  { type: "error", name: "InvalidRoute", inputs: [{ name: "route", type: "uint8" }] },
  { type: "error", name: "RenounceDisabled", inputs: [] },
] as const;
