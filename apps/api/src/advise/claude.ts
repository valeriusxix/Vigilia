// Claude advisory for /v1/advise (AGENT.md 9.3). Any failure throws, so the route returns
// a 5xx and x402 does not settle (N9).
import Anthropic from "@anthropic-ai/sdk";
import type { Advisory, RiskResponse } from "@vigilia/shared";
import { ADVISE_SYSTEM_PROMPT, ADVISORY_JSON_SCHEMA } from "./prompt";

export class AdvisoryError extends Error {}

export interface Advisor {
  advise(risk: RiskResponse): Promise<Advisory>;
}

/** Cut at a word boundary so the field fits its documented limit. */
export function clamp(s: string, max: number): string {
  const t = s.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export class ClaudeAdvisor implements Advisor {
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly model: string,
  ) {
    // 25 s budget; no SDK retries, a slow advisory should fail fast and not charge.
    this.client = new Anthropic({ apiKey, timeout: 25_000, maxRetries: 0 });
  }

  async advise(risk: RiskResponse): Promise<Advisory> {
    // The model sees engine output only; the request id and disclaimer add nothing.
    const { requestId: _r, disclaimer: _d, attestation: _a, ...input } = risk;

    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 2000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: ADVISE_SYSTEM_PROMPT,
        output_config: { effort: "low", format: { type: "json_schema", schema: ADVISORY_JSON_SCHEMA } },
        messages: [{ role: "user", content: JSON.stringify(input) }],
      });
    } catch (err) {
      if (err instanceof Anthropic.APIError) throw new AdvisoryError(`Claude API error ${err.status ?? ""}: ${err.message}`);
      throw new AdvisoryError(`Claude request failed: ${String(err)}`);
    }

    if (response.stop_reason === "refusal") {
      throw new AdvisoryError(`Claude declined (${response.stop_details?.category ?? "no category"})`);
    }
    if (response.stop_reason !== "end_turn") throw new AdvisoryError(`unexpected stop_reason ${response.stop_reason}`);

    const text = response.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")?.text;
    if (!text) throw new AdvisoryError("Claude returned no text");
    let parsed: { headline: string; summary: string; watchItems: string[]; whatWouldChangeThis: string };
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new AdvisoryError("Claude returned invalid JSON");
    }
    return {
      headline: clamp(parsed.headline, 90),
      summary: clamp(parsed.summary, 400),
      watchItems: (parsed.watchItems ?? []).slice(0, 3).map((w) => clamp(w, 120)),
      whatWouldChangeThis: clamp(parsed.whatWouldChangeThis, 200),
      model: response.model,
    };
  }
}
