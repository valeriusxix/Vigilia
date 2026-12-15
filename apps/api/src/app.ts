import { randomUUID } from "node:crypto";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import type { Logger } from "pino";
import { z } from "zod";
import { positionInputSchema, quoteQuerySchema, ROUTES, PRODUCT_NAME, PRODUCT_MOTTO_EN, type RouteName } from "@vigilia/shared";
import { AdvisoryError, type Advisor } from "./advise/claude";
import { attestationRef, enqueue, getAttestation, recentAttestations, type Attester } from "./attester";
import type { MarketCalendarFile } from "./config";
import { recordCall, stats, type Db } from "./db";
import { llmsTxt } from "./llms";
import { NoFeedError, UnknownTokenError, type MarketData } from "./market";
import { openApiDocument } from "./openapi";
import { buildQuote, buildRisk, stockItem, stockItemWithoutFeed } from "./service";
import { readSettlement } from "./x402";

export interface AppDeps {
  market: MarketData;
  calendar: MarketCalendarFile;
  db: Db;
  attester: Pick<Attester, "nudge" | "balanceEth" | "enabled">;
  advisor: Advisor | null;
  payment: express.RequestHandler | null;
  log: Logger;
  network: string;
  ledgerAddress: string | null;
  ownWallets: Set<string>;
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

function mapUpstream(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof UnknownTokenError) return new HttpError(404, "UNKNOWN_TOKEN", err.message);
  if (err instanceof NoFeedError) return new HttpError(404, "NO_FEED", err.message);
  if (err instanceof AdvisoryError) return new HttpError(503, "ADVISORY_UNAVAILABLE", "The advisory could not be written right now. You were not charged.");
  return new HttpError(502, "UPSTREAM_UNAVAILABLE", "Price data could not be read right now. You were not charged.");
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
      allowedHeaders: ["content-type", "PAYMENT-SIGNATURE", "X-PAYMENT", "accept"],
    }),
  );
  app.use(express.json({ limit: "10kb" }));

  // One counter per route: a crawler reading /llms.txt must not use up a visitor's /v1/stocks budget.
  const freeLimit = () => rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false });

  // ---------- free ----------
  app.get("/", freeLimit(), (_req, res) => {
    res.json({
      name: PRODUCT_NAME,
      tagline: PRODUCT_MOTTO_EN,
      version: deps.version,
      network: deps.network,
      ledger: deps.ledgerAddress ? { address: deps.ledgerAddress, chainId: Number(deps.network.split(":")[1]) } : null,
      endpoints: [
        { method: "GET", path: "/v1/stocks", price: "free" },
        ...Object.values(ROUTES).map((r) => ({ method: r.method, path: r.path, price: r.price })),
        { method: "GET", path: "/v1/attestations", price: "free" },
        { method: "GET", path: "/v1/attestations/:requestId", price: "free" },
        { method: "GET", path: "/v1/stats", price: "free" },
        { method: "GET", path: "/openapi.json", price: "free" },
        { method: "GET", path: "/llms.txt", price: "free" },
        { method: "GET", path: "/health", price: "free" },
      ],
    });
  });

  app.get("/health", freeLimit(), async (_req, res) => {
    const [feeds, balance] = await Promise.all([deps.market.health(), deps.attester.balanceEth()]);
    res.json({ ok: feeds.feedsReachable, feedsReachable: feeds.feedsReachable, ledgerReachable: balance !== null, attesterBalanceEth: balance });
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
              deps.log.warn({ token: tok.address, err: err instanceof Error ? err.message : String(err) }, "feed read failed");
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

  app.get("/v1/attestations/:requestId", freeLimit(), (req, res, next) => {
    const id = req.params.requestId;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return next(new HttpError(400, "INVALID_INPUT", "requestId must be a UUID"));
    const a = getAttestation(deps.db, id);
    if (!a) return next(new HttpError(404, "NOT_FOUND", "No attestation with that requestId"));
    // Say whether anything is writing to the ledger, so "pending" is not read as "on its way".
    res.json({ ...a, ledgerWriter: deps.attester.enabled ? "on" : "off" });
  });

  // ---------- paid ----------
  // Validate before payment so a malformed request never gets as far as a 402 it cannot use.
  app.get(ROUTES.quote.path, (req, _res, next) => {
    try {
      parse(quoteQuerySchema, req.query);
      next();
    } catch (err) {
      next(err);
    }
  });
  app.post([ROUTES.risk.path, ROUTES.advise.path], (req, _res, next) => {
    try {
      parse(positionInputSchema, req.body);
      // Without an advisor the call can only fail: say so before asking for a payment.
      if (req.path === ROUTES.advise.path && !deps.advisor)
        throw new HttpError(503, "ADVISORY_UNAVAILABLE", "The advisory is switched off on this server. You were not charged.");
      next();
    } catch (err) {
      next(err);
    }
  });
  if (deps.payment) app.use(deps.payment);

  /** Record the payment and enqueue the attestation only once the response really went out. */
  const afterSuccess = (res: Response, route: RouteName, token: string, body: Record<string, unknown>, hash: `0x${string}`) => {
    res.on("finish", () => {
      if (res.statusCode >= 400) return;
      try {
        // Free mode (no x402) takes no money, so there is no call to count as revenue (N12).
        if (deps.payment) {
          const s = readSettlement(res);
          if (!s) deps.log.warn({ requestId: rid(res), route }, "paid route answered but the settlement header could not be read; call kept out of /v1/stats");
          recordCall(deps.db, {
            requestId: rid(res),
            route,
            token,
            payer: s?.payer ?? null,
            amountUsd: ROUTES[route].priceUsd,
            amountAtomic: s?.amount ?? null,
            network: s?.network ?? deps.network,
            settlement: s?.transaction ?? null,
            isOwn: s?.payer ? deps.ownWallets.has(s.payer) : false,
            createdAt: Date.now(),
          });
        }
        enqueue(deps.db, { requestId: rid(res), route, body: body as never }, hash);
        deps.attester.nudge();
      } catch (err) {
        deps.log.error({ err: String(err), requestId: rid(res) }, "post-response bookkeeping failed");
      }
    });
  };

  const respondPaid = (res: Response, route: RouteName, token: string, body: Record<string, unknown>) => {
    const ref = attestationRef(rid(res), body);
    afterSuccess(res, route, token, body, ref.responseHash);
    res.setHeader("X-Request-Id", rid(res));
    res.status(200).json({ ...body, attestation: ref });
  };

  app.get(ROUTES.quote.path, async (req, res, next) => {
    try {
      const { token } = parse(quoteQuerySchema, req.query);
      const t = now();
      const snap = await deps.market.snapshot(token, Math.floor(t.getTime() / 1000));
      respondPaid(res, "quote", token, buildQuote(rid(res), snap, deps.calendar, t));
    } catch (err) {
      next(mapUpstream(err));
    }
  });

  app.post(ROUTES.risk.path, async (req, res, next) => {
    try {
      const pos = parse(positionInputSchema, req.body);
      const t = now();
      const snap = await deps.market.snapshot(pos.token, Math.floor(t.getTime() / 1000));
      respondPaid(res, "risk", pos.token, buildRisk(rid(res), snap, pos, deps.calendar, t));
    } catch (err) {
      next(mapUpstream(err));
    }
  });

  app.post(ROUTES.advise.path, async (req, res, next) => {
    try {
      if (!deps.advisor) throw new AdvisoryError("advisor not configured");
      const pos = parse(positionInputSchema, req.body);
      const t = now();
      const snap = await deps.market.snapshot(pos.token, Math.floor(t.getTime() / 1000));
      const risk = buildRisk(rid(res), snap, pos, deps.calendar, t);
      const advisory = await deps.advisor.advise(risk).catch((err: unknown) => {
        if (err instanceof AdvisoryError) throw err;
        // An API error from Claude (rate limit, overload, network) is the advisor's failure, not the feed's.
        deps.log.warn({ err: err instanceof Error ? err.message : String(err), requestId: rid(res) }, "advisor call failed");
        throw new AdvisoryError("advisor call failed");
      });
      const { flags, warnings, disclaimer, ...head } = risk;
      respondPaid(res, "advise", pos.token, { ...head, flags, advisory, warnings, disclaimer });
    } catch (err) {
      next(mapUpstream(err));
    }
  });

  app.use((_req, res) => sendError(res, 404, "NOT_FOUND", "No such route"));

  // Every error is JSON and a 4xx/5xx, so x402 never settles a failed call (N9).
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return sendError(res, err.status, err.code, err.message);
    if (err && typeof err === "object" && "type" in err && (err as { type: string }).type === "entity.too.large")
      return sendError(res, 413, "TOO_LARGE", "Request body is over 10 kb");
    if (err instanceof SyntaxError) return sendError(res, 400, "INVALID_JSON", "Request body is not valid JSON");
    deps.log.error({ err: err instanceof Error ? err.message : String(err), requestId: rid(res) }, "unhandled error");
    sendError(res, 500, "INTERNAL", "Something went wrong. You were not charged.");
  });

  return app;
}
