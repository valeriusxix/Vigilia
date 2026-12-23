// Claude advisory for /v1/advise (AGENT.md 9.3). Any failure throws, so the route returns
// a 5xx and x402 does not settle (N9).
import Anthropic from "@anthropic-ai/sdk";
import type { Advisory, RiskResponse } from "@vigilia/shared";
import { z } from "zod";
import { safeError } from "../safeError";
import { unknownFigures } from "./numbers";
import { ADVISE_SYSTEM_PROMPT, ADVISORY_JSON_SCHEMA } from "./prompt";

export class AdvisoryError extends Error {}

/** What the model must return. A gateway may not enforce the JSON schema, so the server checks it again. */
const modelOutputSchema = z.object({
  headline: z.string().min(1),
  summary: z.string().min(1),
  watchItems: z.array(z.string()),
  whatWouldChangeThis: z.string().min(1),
});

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

  private readonly viaGateway: boolean;

  /**
   * Either a direct Anthropic key, or a gateway (such as Orbio) that takes a bearer token
   * at its own base URL. Unset values are passed as null so nothing is read from elsewhere.
   */
  constructor(
    opts: { apiKey?: string; authToken?: string; baseURL?: string },
    private readonly model: string,
  ) {
    this.viaGateway = Boolean(opts.baseURL);
    // 25 s budget; no SDK retries, a slow advisory should fail fast and not charge.
    this.client = new Anthropic({
      apiKey: opts.apiKey ?? null,
      authToken: opts.authToken ?? null,
      baseURL: opts.baseURL ?? null,
      timeout: 25_000,
      maxRetries: 0,
    });
  }

  async advise(risk: RiskResponse): Promise<Advisory> {
    // The model sees engine output only; the request id, the salt and the disclaimer add nothing.
    const { requestId: _r, salt: _s, disclaimer: _d, attestation: _a, ...input } = risk;

    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 2000,
        // Server-side refusal fallback is an Anthropic beta; a gateway may not pass it through.
        ...(this.viaGateway ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
        system: ADVISE_SYSTEM_PROMPT,
        output_config: { effort: "low", format: { type: "json_schema", schema: ADVISORY_JSON_SCHEMA } },
        messages: [{ role: "user", content: JSON.stringify(input) }],
      });
    } catch (err) {
      if (err instanceof Anthropic.APIError) throw new AdvisoryError(`Claude API error ${err.status ?? ""}: ${safeError(err)}`);
      throw new AdvisoryError(`Claude request failed: ${safeError(err)}`);
    }

    if (response.stop_reason === "refusal") {
      throw new AdvisoryError(`Claude declined (${response.stop_details?.category ?? "no category"})`);
    }
    if (response.stop_reason !== "end_turn") throw new AdvisoryError(`unexpected stop_reason ${response.stop_reason}`);

    const text = response.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")?.text;
    if (!text) throw new AdvisoryError("Claude returned no text");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new AdvisoryError("Claude returned invalid JSON");
    }
    const checked = modelOutputSchema.safeParse(json);
    if (!checked.success) throw new AdvisoryError(`Claude's reply did not match the advisory schema: ${checked.error.issues[0]?.message ?? "invalid"}`);
    const parsed = checked.data;
    const advisory = {
      headline: clamp(parsed.headline, 90),
      summary: clamp(parsed.summary, 400),
      watchItems: parsed.watchItems.slice(0, 3).map((w) => clamp(w, 120)),
      whatWouldChangeThis: clamp(parsed.whatWouldChangeThis, 200),
    };
    // N10, on the text as it will be sold (after cutting to length).
    const unknown = unknownFigures(advisory, risk);
    if (unknown.length > 0) throw new AdvisoryError(`the advisory has figures the engine did not produce: ${unknown.slice(0, 5).join(", ")}`);
    return { ...advisory, model: response.model };
  }
}
