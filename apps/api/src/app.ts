import { randomUUID } from "node:crypto";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import type { Logger } from "pino";
import { z } from "zod";
import { NotFiniteError } from "@vigilia/engine";
import {
  ANSWER_KEY_HEADER,
  answerKeySchema,
  LEDGER_CHAIN_ID,
  positionInputSchema,
  PRODUCT_MOTTO_EN,
  PRODUCT_NAME,
  quoteQuerySchema,
  responseHash,
  ROUTES,
  type RouteName,
} from "@vigilia/shared";
import { AdvisoryError, type Advisor } from "./advise/claude";
import { newAnswerKey } from "./answers";
import { answerKeyTaken, attestationRef, enqueue, getAnswer, getAttestation, recentAttestations, type Attester } from "./attester";
import type { MarketCalendarFile } from "./config";
import { stats, type Db } from "./db";
import { llmsTxt } from "./llms";
import { NoFeedError, UnknownTokenError, type MarketData } from "./market";
import { openApiDocument } from "./openapi";
import { callContext, type CallContext, type PaymentDesk } from "./payments";
import { safeError } from "./safeError";
import { buildQuote, buildRisk, stockItem, stockItemWithoutFeed } from "./service";
import { buildPaymentMiddleware, type PaymentOptions } from "./x402";

export interface AppDeps {
  market: MarketData;
  calendar: MarketCalendarFile;
  db: Db;
  attester: Pick<Attester, "nudge" | "balanceEth" | "enabled" | "backlog">;
  advisor: Advisor | null;
  /** How paid routes are paid for; null answers them for free (ALLOW_UNPAID, local development). */
  payment: PaymentOptions | null;
  desk: PaymentDesk;
  log: Logger;
  network: string;
  ledgerAddress: string | null;
  corsOrigins: string[];
  version: string;
  /** Reverse proxies in front of the API (Express "trust proxy"); see TRUST_PROXY_HOPS. */
  trustProxyHops?: number;
  now?: () => Date;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type Locals = { requestId: string };
const rid = (res: Response) => (res.locals as Locals).requestId;

function sendError(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message }, requestId: rid(res) });
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    throw new HttpError(400, "INVALID_INPUT", msg);
  }
  return r.data;
}

/** What the caller may know. The real cause goes to the log (see `failed`), never to the caller. */
function mapUpstream(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof NotFiniteError) return new HttpError(400, "OUT_OF_RANGE", "These numbers don't give a meaningful result. Check them and try again. You were not charged.");
  if (err instanceof UnknownTokenError) return new HttpError(404, "UNKNOWN_TOKEN", err.message);
  if (err instanceof NoFeedError) return new HttpError(404, "NO_FEED", err.message);
  if (err instanceof AdvisoryError) return new HttpError(503, "ADVISORY_UNAVAILABLE", "The advisory could not be written right now. You were not charged.");
  return new HttpError(502, "UPSTREAM_UNAVAILABLE", "Price data could not be read right now. You were not charged.");
}

const ADVISORIES_USED_UP = "Today's advisories are used up. You were not charged. Risk checks still work, and advisories come back within a day.";

/**
 * x402 answers its own failures with a bare status or one word. Say what happened to the money
 * instead, in the same shape as every other error. Answers from our own handlers pass untouched.
 */
function explainPaymentErrors(res: Response, ctx: CallContext): void {
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const ours = typeof (body as { error?: unknown } | null)?.error === "object";
    if (res.statusCode < 400 || ours) return json(body);
    const say = (status: number, code: string, message: string) => {
      res.status(status);
      return json({ error: { code, message }, requestId: ctx.requestId });
    };
    if (ctx.refusal) {
      // Not a request for payment: one was made, and this service turned the call away.
      res.removeHeader("PAYMENT-REQUIRED");
      return say(ctx.refusal.status, ctx.refusal.code, ctx.refusal.message);
    }
    if (ctx.outcome === "unknown")
      return say(
        502,
        "PAYMENT_UNCONFIRMED",
        "The payment service did not confirm the payment in time, so it may still go through. Don't pay again yet: ask GET /v1/answer with your answer key in a minute or two, or check your wallet.",
      );
    if (ctx.outcome === "not_charged") return say(402, "PAYMENT_FAILED", "The payment could not be collected, so you were not charged and no answer was sent. Check your USDC balance and sign again.");
    if (res.statusCode >= 500) return say(502, "PAYMENT_SERVICE_UNAVAILABLE", "The payment service could not be reached. You were not charged.");
    return json(body);
  };
}

export function createApp(deps: AppDeps): express.Express {
  const now = deps.now ?? (() => new Date());
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", deps.trustProxyHops ?? 1);

  app.use((req, res, next) => {
    (res.locals as Locals).requestId = randomUUID();
    next();
  });
  app.use(helmet());
  app.use(
    cors({
      origin: deps.corsOrigins,
      exposedHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-Request-Id"],
      allowedHeaders: ["content-type", "PAYMENT-SIGNATURE", "X-PAYMENT", "accept", ANSWER_KEY_HEADER],
    }),
  );
  app.use(express.json({ limit: "10kb" }));

  const perMinute = (limit: number) =>
    rateLimit({
      windowMs: 60_000,
      limit,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      handler: (_req, res) => sendError(res, 429, "RATE_LIMITED", "Too many requests from this address. Wait a minute and try again. You were not charged."),
    });
  // One counter per route: a crawler reading /llms.txt must not use up a visitor's /v1/stocks budget.
  const freeLimit = () => perMinute(60);

  /** A failed read or advisory on a paid route: log the cause, so misuse, a dead key or a broken feed shows. */
  const failed = (res: Response, route: RouteName, err: unknown): HttpError => {
    const out = mapUpstream(err);
    const line = { requestId: rid(res), route, status: out.status, code: out.code, err: safeError(err) };
    if (out.status >= 500) deps.log.error(line, "paid call failed; not charged");
    else deps.log.warn(line, "paid call refused; not charged");
    return out;
  };

  /** The answer key a client sent, if any. */
  const sentKey = (req: Request): string | undefined => {
    const raw = req.get(ANSWER_KEY_HEADER);
    if (raw === undefined) return undefined;
    const r = answerKeySchema.safeParse(raw);
    if (!r.success) throw new HttpError(400, "INVALID_ANSWER_KEY", `${ANSWER_KEY_HEADER} ${r.error.issues[0]!.message}`);
    return r.data;
  };

  // ---------- free ----------
  app.get("/", freeLimit(), (_req, res) => {
    res.json({
      name: PRODUCT_NAME,
      tagline: PRODUCT_MOTTO_EN,
      version: deps.version,
      network: deps.network,
      ledger: deps.ledgerAddress ? { address: deps.ledgerAddress, chainId: LEDGER_CHAIN_ID } : null,
      endpoints: [
        { method: "GET", path: "/v1/stocks", price: "free" },
        ...Object.values(ROUTES).map((r) => ({ method: r.method, path: r.path, price: r.price })),
        { method: "GET", path: "/v1/answer", price: "free" },
        { method: "GET", path: "/v1/attestations", price: "free" },
        { method: "GET", path: "/v1/attestations/:id", price: "free" },
        { method: "GET", path: "/v1/stats", price: "free" },
        { method: "GET", path: "/openapi.json", price: "free" },
        { method: "GET", path: "/llms.txt", price: "free" },
        { method: "GET", path: "/health", price: "free" },
      ],
    });
  });

  app.get("/health", freeLimit(), async (_req, res) => {
    const [feeds, balance] = await Promise.all([deps.market.health(), deps.attester.balanceEth()]);
    res.json({
      ok: feeds.feedsReachable,
      feedsReachable: feeds.feedsReachable,
      ledgerReachable: balance !== null,
      attesterBalanceEth: balance,
      ledgerBacklog: deps.attester.backlog(),
    });
  });

  app.get("/openapi.json", freeLimit(), (_req, res) => res.json(openApiDocument(deps.version)));
  app.get("/llms.txt", freeLimit(), (_req, res) => res.type("text/plain").send(llmsTxt()));

  app.get("/v1/stocks", freeLimit(), async (_req, res, next) => {
    try {
      const tokens = await deps.market.listTokens();
      const t = now();
      const items = await Promise.all(
        tokens.map((tok) =>
          deps.market.latest(tok.address).then(
            (s) => stockItem(s, deps.calendar, t),
            (err: unknown) => {
              // No feed is a fact about the token; anything else is a read that failed just now.
              if (err instanceof NoFeedError) return stockItemWithoutFeed(tok);
              deps.log.warn({ token: tok.address, err: safeError(err) }, "feed read failed");
              return { ...stockItemWithoutFeed(tok), feedError: "The price feed could not be read right now." };
            },
          ),
        ),
      );
      res.json({ asOf: t.toISOString(), stocks: items });
    } catch (err) {
      next(mapUpstream(err));
    }
  });

  app.get("/v1/stats", freeLimit(), (_req, res) => res.json(stats(deps.db)));

  app.get("/v1/attestations", freeLimit(), (req, res, next) => {
    try {
      const { limit } = parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }).strict(), req.query);
      res.json({ attestations: recentAttestations(deps.db, limit) });
    } catch (err) {
      next(err);
    }
  });

  app.get("/v1/attestations/:id", freeLimit(), (req, res, next) => {
    try {
      const id = req.params.id as string;
      if (!/^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|0x[0-9a-f]{64})$/i.test(id)) throw new HttpError(400, "INVALID_INPUT", "id must be a request id (UUID) or its keccak256 hash");
      const a = getAttestation(deps.db, id, sentKey(req));
      if (!a) throw new HttpError(404, "NOT_FOUND", "No attestation with that id");
      // Say whether anything is writing to the ledger, so "pending" is not read as "on its way".
      res.set("Cache-Control", "no-store").vary(ANSWER_KEY_HEADER).json({ ...a, ledgerWriter: deps.attester.enabled ? "on" : "off" });
    } catch (err) {
      next(err);
    }
  });

  // The whole answer again, for the caller who holds its key: a dropped connection must not cost a paid answer.
  app.get("/v1/answer", freeLimit(), (req, res, next) => {
    try {
      const key = sentKey(req);
      if (!key) throw new HttpError(400, "INVALID_ANSWER_KEY", `Send the answer's key in the ${ANSWER_KEY_HEADER} header`);
      const a = getAnswer(deps.db, key, deps.attester.enabled);
      if (!a) throw new HttpError(404, "NOT_FOUND", "No answer is stored for this key. If a call just failed, it was not charged.");
      if (a.state === "unsettled") throw new HttpError(409, "PAYMENT_UNCONFIRMED", "The payment for this answer is still being confirmed. Try again in a minute.");
      res.set("Cache-Control", "no-store").vary(ANSWER_KEY_HEADER).json({ ...a.response, attestation: a.attestation });
    } catch (err) {
      next(err);
    }
  });

  // ---------- paid ----------
  const paidPaths = [ROUTES.quote.path, ROUTES.risk.path, ROUTES.advise.path];
  // Before anything else: each request here can cost a payment check, price reads and a Claude call.
  app.use(paidPaths, perMinute(60));

  // Validate before payment so a malformed request never gets as far as a 402 it cannot use.
  const checkKey = (req: Request) => {
    const key = sentKey(req);
    if (key && answerKeyTaken(deps.db, key))
      throw new HttpError(409, "ANSWER_KEY_USED", "This answer key already has an answer. Fetch it from GET /v1/answer, or send a new key for a new check. You were not charged.");
  };
  app.get(ROUTES.quote.path, (req, _res, next) => {
    try {
      parse(quoteQuerySchema, req.query);
      checkKey(req);
      next();
    } catch (err) {
      next(err);
    }
  });
  app.post([ROUTES.risk.path, ROUTES.advise.path], (req, _res, next) => {
    try {
      parse(positionInputSchema, req.body);
      checkKey(req);
      next();
    } catch (err) {
      next(err);
    }
  });
  // When the advisory can only fail, say so before asking for a payment.
  app.post(ROUTES.advise.path, (_req, _res, next) => {
    if (!deps.advisor) return next(new HttpError(503, "ADVISORY_UNAVAILABLE", "The advisory is switched off on this server. You were not charged."));
    if (deps.desk.advisoriesLeft() === 0) return next(new HttpError(503, "ADVISORY_UNAVAILABLE", ADVISORIES_USED_UP));
    next();
  });
  if (deps.payment) {
    const collect = buildPaymentMiddleware({ ...deps.payment, desk: deps.desk });
    app.use((req, res, next) => {
      const path = req.path.toLowerCase().replace(/\/+$/, "");
      const route = (Object.keys(ROUTES) as RouteName[]).find((r) => ROUTES[r].path === path);
      // Without a context the payment desk refuses, so a paid route this misses is closed, not free.
      if (!route) return collect(req, res, next);
      const ctx: CallContext = { requestId: rid(res), route };
      res.setHeader("X-Request-Id", ctx.requestId);
      explainPaymentErrors(res, ctx);
      callContext.run(ctx, () => collect(req, res, next));
    });
  }

  /**
   * Store the answer, then send it. With payments on it is stored as "unsettled": x402 collects next,
   * and the payment desk books the call and releases the answer the moment the money has moved,
   * whether or not the caller is still there to receive it.
   */
  const respondPaid = (req: Request, res: Response, route: RouteName, body: Record<string, unknown>) => {
    const answerKey = sentKey(req) ?? newAnswerKey();
    const ref = attestationRef(rid(res), body, deps.attester.enabled, answerKey);
    enqueue(deps.db, { requestId: rid(res), route, body: body as never }, { hash: ref.responseHash, answerKey, state: deps.payment ? "unsettled" : "pending" });
    if (!deps.payment) deps.attester.nudge();
    res.setHeader("X-Request-Id", rid(res));
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ ...body, attestation: ref });
  };

  app.get(ROUTES.quote.path, async (req, res, next) => {
    try {
      const { token } = parse(quoteQuerySchema, req.query);
      const t = now();
      const snap = await deps.market.snapshot(token, Math.floor(t.getTime() / 1000));
      respondPaid(req, res, "quote", buildQuote(rid(res), snap, deps.calendar, t));
    } catch (err) {
      next(failed(res, "quote", err));
    }
  });

  app.post(ROUTES.risk.path, async (req, res, next) => {
    try {
      const pos = parse(positionInputSchema, req.body);
      const t = now();
      const snap = await deps.market.snapshot(pos.token, Math.floor(t.getTime() / 1000));
      respondPaid(req, res, "risk", buildRisk(rid(res), snap, pos, deps.calendar, t));
    } catch (err) {
      next(failed(res, "risk", err));
    }
  });

  app.post(ROUTES.advise.path, async (req, res, next) => {
    try {
      if (!deps.advisor) throw new AdvisoryError("advisor not configured");
      const pos = parse(positionInputSchema, req.body);
      const t = now();
      const snap = await deps.market.snapshot(pos.token, Math.floor(t.getTime() / 1000));
      const risk = buildRisk(rid(res), snap, pos, deps.calendar, t);
      // Everything that can fail for free fails before Claude is paid: buildRisk refuses a result that
      // isn't finite, and this hashes the same values the final answer will hold.
      responseHash({ ...risk });
      const payer = callContext.getStore()?.payer ?? null;
      if (!deps.desk.reserveAdvisory(rid(res), payer)) throw new HttpError(503, "ADVISORY_UNAVAILABLE", ADVISORIES_USED_UP);
      const advisory = await deps.advisor.advise(risk).catch((err: unknown) => {
        // An API error from Claude (rate limit, overload, network) is the advisor's failure, not the feed's.
        throw err instanceof AdvisoryError ? err : new AdvisoryError(`advisor call failed: ${safeError(err)}`);
      });
      const { flags, warnings, disclaimer, ...head } = risk;
      respondPaid(req, res, "advise", { ...head, flags, advisory, warnings, disclaimer });
    } catch (err) {
      next(failed(res, "advise", err));
    }
  });

  app.use((_req, res) => sendError(res, 404, "NOT_FOUND", "No such route"));

  // Every error is JSON and a 4xx/5xx, so x402 never settles a failed call (N9).
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return sendError(res, err.status, err.code, err.message);
    if (err && typeof err === "object" && "type" in err && (err as { type: string }).type === "entity.too.large")
      return sendError(res, 413, "TOO_LARGE", "Request body is over 10 kb");
    if (err instanceof SyntaxError) return sendError(res, 400, "INVALID_JSON", "Request body is not valid JSON");
    deps.log.error({ err: safeError(err), requestId: rid(res) }, "unhandled error");
    sendError(res, 500, "INTERNAL", "Something went wrong. You were not charged.");
  });

  return app;
}
