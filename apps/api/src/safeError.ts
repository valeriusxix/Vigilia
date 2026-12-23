// Error text that is fit to log or store (rule N7). viem and fetch put the full request address in
// their messages, and many RPC providers carry the API key in that address.
import { BaseError } from "viem";

const MAX = 300;

/** Any address with a scheme becomes its host alone; the path, query and login parts are where keys live. */
const stripUrls = (s: string) =>
  s.replace(/\b([a-z][a-z0-9+.-]*):\/\/[^\s"'<>`)\]}]+/gi, (url) => {
    try {
      return `[${new URL(url).hostname}]`;
    } catch {
      return "[address removed]";
    }
  });

/** Tokens that name themselves: bearer headers and provider-prefixed keys. */
const stripTokens = (s: string) =>
  s.replace(/\bBearer\s+[^\s"',]+/gi, "Bearer [removed]").replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[key removed]");

export const scrub = (s: string): string => stripTokens(stripUrls(s));

/** One short line for an error of any kind, with addresses and keys taken out. */
export function safeError(err: unknown): string {
  const text =
    err instanceof BaseError ? `${err.name}: ${err.shortMessage}` : err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return scrub(text).replace(/\s+/g, " ").trim().slice(0, MAX);
}
