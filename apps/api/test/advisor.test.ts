import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import type { RiskResponse } from "@vigilia/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClaudeAdvisor } from "../src/advise/claude";

// A stand-in for an Anthropic-compatible gateway (such as Orbio): records what it receives.
let seen: { path?: string; headers?: IncomingHttpHeaders; body?: Record<string, unknown> } = {};
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    seen = { path: req.url, headers: req.headers, body: JSON.parse(raw) };
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        stop_reason: "end_turn",
        content: [
          {
            type: "text",
            text: JSON.stringify({ headline: "Feed is live", summary: "ok", watchItems: ["open"], whatWouldChangeThis: "a gap" }),
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  });
});
let base = "";

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("ClaudeAdvisor through a gateway", () => {
  it("sends a bearer token to the gateway's base URL and leaves out the Anthropic-only beta", async () => {
    const advisor = new ClaudeAdvisor({ authToken: "sk-test-token", baseURL: base }, "claude-opus-5-5");
    const out = await advisor.advise({ requestId: "r1", disclaimer: "d" } as unknown as RiskResponse);

    expect(out.headline).toBe("Feed is live");
    expect(seen.path).toBe("/api/v1/messages");
    expect(seen.headers?.authorization).toBe("Bearer sk-test-token");
    expect(seen.headers?.["x-api-key"]).toBeUndefined();
    expect(String(seen.headers?.["anthropic-beta"] ?? "")).not.toContain("server-side-fallback");
    expect(seen.body?.fallbacks).toBeUndefined();
    expect(seen.body?.model).toBe("claude-opus-5-5");
  });
});
