import { z } from "zod";
import {
  adviseResponseSchema,
  ANSWER_KEY_HEADER,
  errorBodySchema,
  positionInputSchema,
  PRODUCT_NAME,
  quoteResponseSchema,
  riskResponseSchema,
  ROUTES,
  stockListItemSchema,
} from "@vigilia/shared";

const js = (s: z.ZodType) => z.toJSONSchema(s, { unrepresentable: "any" });
/** Accepted on every paid call, and what opens a stored answer afterwards. */
const answerKeyParam = (required: boolean) => ({
  name: ANSWER_KEY_HEADER,
  in: "header",
  required,
  schema: { type: "string", pattern: "^[A-Za-z0-9_-]{32,128}$" },
  description: required
    ? "The key that came with the answer (attestation.answerKey), or the one you sent."
    : "Optional: your own random key for this answer, new for every call. With it you can fetch the answer even if the connection drops after paying. Without it the API makes one and returns it as attestation.answerKey.",
});
/** Request bodies are described as the client sends them, before any transform runs. */
const jsIn = (s: z.ZodType) => z.toJSONSchema(s, { unrepresentable: "any", io: "input" });

const paid = (price: string) => ({
  "x-payment": { protocol: "x402", scheme: "exact", price, asset: "USDC" },
  "402": { description: `Payment required (${price} in USDC over x402). Read the PAYMENT-REQUIRED header, pay, retry with PAYMENT-SIGNATURE.` },
});

export function openApiDocument(version: string) {
  const err = { content: { "application/json": { schema: js(errorBodySchema) } } };
  const inUse = { ...err, description: "This payment, wallet or answer key is already in use for another check. This call was not charged." };
  const unpaidOrUnknown = {
    ...err,
    description:
      "Price data or the payment service could not be reached: not charged. The exception is code PAYMENT_UNCONFIRMED: the payment may still go through, so ask GET /v1/answer before paying again.",
  };
  return {
    openapi: "3.1.0",
    info: {
      title: `${PRODUCT_NAME} API`,
      version,
      description:
        "Pay-per-call risk reads for tokenized stocks on Base. Tells you whether a stock token's price is live or frozen, how far it could move before the market reopens, and what that does to a position. Not investment advice.",
    },
    paths: {
      "/v1/stocks": {
        get: {
          summary: "List supported stock tokens with current feed status (free)",
          responses: { "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { asOf: { type: "string" }, stocks: { type: "array", items: js(stockListItemSchema) } } } } } } },
        },
      },
      [ROUTES.quote.path]: {
        get: {
          summary: `Price, feed status and gap risk for one token (${ROUTES.quote.price})`,
          parameters: [{ name: "token", in: "query", required: true, schema: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" } }, answerKeyParam(false)],
          "x-payment": paid(ROUTES.quote.price)["x-payment"],
          responses: { "200": { description: "OK", content: { "application/json": { schema: js(quoteResponseSchema) } } }, "402": paid(ROUTES.quote.price)["402"], "400": err, "404": err, "409": inUse, "429": err, "502": unpaidOrUnknown },
        },
      },
      [ROUTES.risk.path]: {
        post: {
          summary: `Position risk if the price jumps at the next open (${ROUTES.risk.price})`,
          "x-payment": paid(ROUTES.risk.price)["x-payment"],
          parameters: [answerKeyParam(false)],
          requestBody: { required: true, content: { "application/json": { schema: jsIn(positionInputSchema) } } },
          responses: { "200": { description: "OK", content: { "application/json": { schema: js(riskResponseSchema) } } }, "402": paid(ROUTES.risk.price)["402"], "400": err, "404": err, "409": inUse, "429": err, "502": unpaidOrUnknown },
        },
      },
      [ROUTES.advise.path]: {
        post: {
          summary: `Risk plus a plain-English read written by Claude (${ROUTES.advise.price})`,
          "x-payment": paid(ROUTES.advise.price)["x-payment"],
          parameters: [answerKeyParam(false)],
          requestBody: { required: true, content: { "application/json": { schema: jsIn(positionInputSchema) } } },
          responses: { "200": { description: "OK", content: { "application/json": { schema: js(adviseResponseSchema) } } }, "402": paid(ROUTES.advise.price)["402"],
            "400": err,
            "404": err,
            "409": inUse,
            "429": err,
            "502": unpaidOrUnknown,
            "503": { ...err, description: "The advisory is switched off, used up for today, or could not be written. Not charged." },
          },
        },
      },
      "/v1/answer": {
        get: {
          summary: "A paid answer again, for whoever holds its key (free)",
          parameters: [answerKeyParam(true)],
          responses: {
            "200": { description: "The answer exactly as it was paid for, with its attestation" },
            "400": err,
            "404": { ...err, description: "No answer is stored for this key." },
            "409": { ...err, description: "The payment is still being confirmed. Try again in a minute." },
            "429": err,
          },
        },
      },
      "/v1/attestations": {
        get: {
          summary: "The most recent attestations, newest first: hashes, status and the hour, never the answers (free)",
          parameters: [{ name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } }],
          responses: { "200": { description: "OK" }, "400": err, "429": err },
        },
      },
      "/v1/attestations/{id}": {
        get: {
          summary: "The onchain attestation for a paid answer; the answer itself only with its key (free)",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" }, description: "The request id (UUID), or its keccak256 hash as the public list and the ledger show it." },
            { ...answerKeyParam(true), required: false },
          ],
          responses: { "200": { description: "OK" }, "400": err, "404": err, "429": err },
        },
      },
      "/v1/stats": { get: { summary: "Paid calls, split into external payers and our own test wallets (free)", responses: { "200": { description: "OK" } } } },
      "/health": { get: { summary: "Liveness (free)", responses: { "200": { description: "OK" } } } },
      "/openapi.json": { get: { summary: "This document (free)", responses: { "200": { description: "OK" } } } },
      "/llms.txt": { get: { summary: "A plain-text guide for agents (free)", responses: { "200": { description: "OK", content: { "text/plain": {} } } } } },
    },
  };
}
