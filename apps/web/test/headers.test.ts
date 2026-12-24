// The headers Vercel sends with every page, and what the page itself must not need.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const config = JSON.parse(read("vercel.json")) as { rewrites: { destination: string }[]; headers: { source: string; headers: { key: string; value: string }[] }[] };
const headers = Object.fromEntries(config.headers.find((h) => h.source === "/(.*)")!.headers.map((h) => [h.key, h.value]));
const csp = Object.fromEntries(headers["Content-Security-Policy"]!.split(";").map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));

describe("site headers", () => {
  it("run only the site's own scripts and can't be framed by another site", () => {
    expect(csp["script-src"]).toEqual(["'self'"]);
    expect(csp["object-src"]).toEqual(["'none'"]);
    expect(csp["base-uri"]).toEqual(["'none'"]);
    expect(csp["frame-ancestors"]).toEqual(["'none'"]);
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
  });

  it("allow connections only to the API and the two Base networks", () => {
    expect(csp["connect-src"]).toEqual(["'self'", "https://vigilia-api.up.railway.app", "https://sepolia.base.org", "https://mainnet.base.org"]);
  });

  it("no path of the site stands in for the API, so callers can't share its address", () => {
    for (const r of config.rewrites) expect(r.destination).toMatch(/^\//);
  });

  it("the page has no inline script or style for the policy to block", () => {
    const html = read("index.html");
    expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/i);
    for (const tag of html.match(/<script[^>]*>/gi) ?? []) expect(tag).toMatch(/\ssrc=/);
  });
});
