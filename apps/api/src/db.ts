import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** Node's built-in SQLite: no native module to compile on install. */
export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id TEXT NOT NULL UNIQUE,
      route TEXT NOT NULL,
      token TEXT,
      payer TEXT,
      amount_usd REAL NOT NULL,
      amount_atomic TEXT,
      network TEXT,
      settlement TEXT,
      is_own INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attestations (
      request_id TEXT PRIMARY KEY,
      request_id_hash TEXT NOT NULL,
      response_hash TEXT NOT NULL,
      token TEXT NOT NULL,
      feed_updated_at INTEGER NOT NULL,
      feed_answer TEXT NOT NULL,
      feed_status INTEGER NOT NULL,
      band INTEGER NOT NULL,
      route INTEGER NOT NULL,
      route_name TEXT NOT NULL,
      body TEXT NOT NULL,
      chain_id INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      tx_hash TEXT,
      block_number INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      confirmed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS attestations_state ON attestations(state, next_attempt_at);
    CREATE INDEX IF NOT EXISTS attestations_created ON attestations(created_at DESC);
  `);
  return db;
}

export interface CallRow {
  requestId: string;
  route: string;
  token: string | null;
  payer: string | null;
  amountUsd: number;
  amountAtomic: string | null;
  network: string | null;
  settlement: string | null;
  isOwn: boolean;
  createdAt: number;
}

export function recordCall(db: Db, c: CallRow): void {
  db.prepare(
    `INSERT OR IGNORE INTO calls (request_id, route, token, payer, amount_usd, amount_atomic, network, settlement, is_own, created_at)
     VALUES (@requestId, @route, @token, @payer, @amountUsd, @amountAtomic, @network, @settlement, @isOwn, @createdAt)`,
  ).run({ ...c, isOwn: c.isOwn ? 1 : 0 });
}

export interface RouteStats {
  route: string;
  external: { calls: number; revenueUsd: number };
  own: { calls: number; revenueUsd: number };
}

/**
 * N12: revenue split into external payers and Val's own wallets. Only calls with a settled payer
 * count: a row without one has no proof that money moved.
 */
export function stats(db: Db): { routes: RouteStats[]; totals: { external: { calls: number; revenueUsd: number }; own: { calls: number; revenueUsd: number } } } {
  const rows = db
    .prepare(`SELECT route, is_own AS isOwn, COUNT(*) AS calls, COALESCE(SUM(amount_usd), 0) AS revenue FROM calls WHERE payer IS NOT NULL GROUP BY route, is_own`)
    .all() as { route: string; isOwn: number; calls: number; revenue: number }[];
  const byRoute = new Map<string, RouteStats>();
  const totals = { external: { calls: 0, revenueUsd: 0 }, own: { calls: 0, revenueUsd: 0 } };
  for (const r of rows) {
    const s = byRoute.get(r.route) ?? { route: r.route, external: { calls: 0, revenueUsd: 0 }, own: { calls: 0, revenueUsd: 0 } };
    const bucket = r.isOwn ? s.own : s.external;
    bucket.calls += r.calls;
    bucket.revenueUsd = Math.round((bucket.revenueUsd + r.revenue) * 100) / 100;
    const t = r.isOwn ? totals.own : totals.external;
    t.calls += r.calls;
    t.revenueUsd = Math.round((t.revenueUsd + r.revenue) * 100) / 100;
    byRoute.set(r.route, s);
  }
  return { routes: [...byRoute.values()], totals };
}
