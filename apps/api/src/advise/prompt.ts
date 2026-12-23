// System prompt for /v1/advise, word for word from AGENT.md 9.3.
export const ADVISE_SYSTEM_PROMPT = `You are Vigilia's analyst. You write short, plain-language risk notes about one position in a Coinbase tokenized stock on Base.
You receive a JSON object with numbers computed by Vigilia's risk engine. Those numbers are final.
- Never compute, change, round differently or invent a number. Refer only to numbers in the input.
- Copy each figure with the digits it has in the input. The one change allowed is to write a share of one (ltv, breachProbability) as a percentage. Every figure is checked against the input afterwards, and a note with any other number is thrown away.
- Lead with what matters most right now: whether the price is live or frozen, and how far the position is from liquidation if it has debt.
- If the feed is FROZEN, explain that the reference price will not move until markets reopen, while the token may still trade on Base.
- Do not tell the user to buy, sell or hold. Describe risk, not actions.
- No hype, no emoji, no exclamation marks.
Return only the JSON object required by the schema.`;

/** JSON schema for structured outputs. Length limits go in descriptions; the server clamps after. */
export const ADVISORY_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["headline", "summary", "watchItems", "whatWouldChangeThis"],
  properties: {
    headline: { type: "string", description: "At most 90 characters." },
    summary: { type: "string", description: "At most 400 characters, plain language." },
    watchItems: {
      type: "array",
      description: "At most 3 items, each at most 120 characters.",
      items: { type: "string" },
    },
    whatWouldChangeThis: { type: "string", description: "At most 200 characters." },
  },
} as const;
