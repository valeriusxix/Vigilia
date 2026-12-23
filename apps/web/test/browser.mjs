// Opens every page of the built site in Chrome, with the headers Vercel will send, and fails on
// anything the Content-Security-Policy blocks, on any script error and on a page that stays empty.
// A policy that is too tight would leave visitors with a blank page and nothing in the build to show it.
//
//   VITE_API_URL=https://vigilia-api.up.railway.app pnpm --filter @vigilia/web build
//   node apps/web/test/browser.mjs
//
// No packages: it talks to an installed Chrome over its own debugging socket. The API is stood in
// for by the answers below, so nothing here reaches the live service.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const API = "https://vigilia-api.up.railway.app";
const TOKEN = `0x${"11".repeat(20)}`;

const vercel = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8"));
const siteHeaders = Object.fromEntries(vercel.headers.flatMap((h) => h.headers).map((h) => [h.key, h.value]));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff" };

const site = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
  const file = join(dist, path);
  const found = file.startsWith(dist) && existsSync(file) && statSync(file).isFile() ? file : path.startsWith("/assets/") ? null : join(dist, "index.html");
  if (!found) return res.writeHead(404).end();
  res.writeHead(200, { ...siteHeaders, "content-type": TYPES[extname(found)] ?? "application/octet-stream" }).end(readFileSync(found));
});

const feed = (status) => ({ status, answer: "40000000000", price: "400.00", updatedAt: new Date(Date.now() - 600_000).toISOString(), ageSeconds: 600, nextExpectedLiveAt: null });
const tickers = ["AAPL", "AMZN", "GOOGL", "META", "MSFT", "NVDA", "TSLA"];
const hash = (c) => `0x${c.repeat(64)}`;
const ANSWERS = {
  "/": { name: "Vigilia", network: "eip155:84532" },
  "/v1/stocks": {
    asOf: new Date().toISOString(),
    stocks: tickers.map((ticker, i) => ({
      address: i === 0 ? TOKEN : `0x${String(i).repeat(40)}`,
      ticker,
      name: `${ticker} (tokenized)`,
      multiplier: "1.000000000000000000",
      feed: feed(i % 3 === 0 ? "FROZEN" : "LIVE"),
      ...(i === 0 ? { warnings: ["A check could not run."] } : {}),
    })),
  },
  "/v1/stats": { routes: [], totals: { external: { calls: 0, revenueUsd: 0 }, own: { calls: 3, revenueUsd: 0.14 } } },
  "/v1/attestations": {
    attestations: [{ requestIdHash: hash("a"), responseHash: hash("b"), route: "risk", token: TOKEN, ticker: "AAPL", status: "pending", chainId: 84532, createdAt: "2026-12-12T09:00:00.000Z" }],
  },
};
ANSWERS[`/v1/attestations/${hash("a")}`] = { ...ANSWERS["/v1/attestations"].attestations[0], ledgerWriter: "on" };

/** Each page, and words that only show once it has drawn itself from the API's answers. */
const PAGES = [
  { path: "/", text: "NVDA", canvas: true },
  { path: `/stock/${TOKEN}`, text: "A check could not run.", canvas: true },
  { path: "/lab", text: "Run risk check" },
  { path: "/proof", text: "AAPL" },
  { path: `/proof?id=${hash("a")}`, text: "has not been written to the ledger yet" },
  { path: "/agents", text: "$0.14" },
];

function openChrome() {
  const bin = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => p && existsSync(p));
  if (!bin) throw new Error("no Chrome found; set CHROME_PATH");
  const profile = mkdtempSync(join(tmpdir(), "vigilia-chrome-"));
  // SwiftShader draws the 3D scene without a graphics card.
  const args = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--window-size=1280,800", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "about:blank"];
  const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
  const socket = new Promise((resolve, reject) => {
    let err = "";
    child.stderr.on("data", (d) => {
      err += d;
      const m = /DevTools listening on (ws:\S+)/.exec(err);
      if (m) resolve(m[1]);
    });
    child.on("exit", () => reject(new Error(`Chrome stopped: ${err.slice(-500)}`)));
    setTimeout(() => reject(new Error("Chrome did not start in 20 s")), 20_000).unref();
  });
  const close = () =>
    new Promise((done) => {
      child.on("exit", () => {
        try {
          rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        } catch {
          // Chrome's helpers may still be writing. A leftover temporary folder is no reason to fail.
        }
        done();
      });
      child.kill();
    });
  return { socket, close };
}

/** The few lines of the DevTools protocol this needs. */
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = () => no(new Error("could not reach Chrome"));
  });
  let id = 0;
  const waiting = new Map();
  const handlers = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const { ok, no } = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) no(new Error(m.error.message));
      else ok(m.result);
    } else handlers.get(`${m.sessionId ?? ""}:${m.method}`)?.(m.params);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((ok, no) => {
      waiting.set(++id, { ok, no });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return { send, on: (sessionId, method, fn) => handlers.set(`${sessionId}:${method}`, fn), close: () => ws.close() };
}

const RECORD_BLOCKED = `window.__blocked = []; document.addEventListener("securitypolicyviolation", (e) => window.__blocked.push(e.effectiveDirective + " " + (e.blockedURI || "inline")));`;

async function openPage(cdp, url) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (m, p) => cdp.send(m, p, sessionId);
  const errors = [];
  cdp.on(sessionId, "Runtime.exceptionThrown", (p) => errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
  // The policy is applied before this point, so a blocked address never gets here.
  cdp.on(sessionId, "Fetch.requestPaused", ({ requestId, request }) => {
    const u = new URL(request.url);
    const answer = u.origin === API ? ANSWERS[u.pathname] : { jsonrpc: "2.0", id: 1, result: "0x" };
    const body = Buffer.from(JSON.stringify(answer ?? { error: { code: "NOT_FOUND", message: "not in the test's answers" } })).toString("base64");
    const headers = [
      ["content-type", "application/json"],
      ["access-control-allow-origin", "*"],
      ["access-control-allow-headers", "*"],
    ].map(([name, value]) => ({ name, value }));
    void send("Fetch.fulfillRequest", { requestId, responseCode: answer ? 200 : 404, responseHeaders: headers, body }).catch(() => {});
  });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: "https://*" }] });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: RECORD_BLOCKED });
  await send("Page.navigate", { url });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { send, evaluate, errors, blocked: () => evaluate("window.__blocked"), close: () => cdp.send("Target.closeTarget", { targetId }) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await check().catch(() => false)) return true;
  return false;
}

/** How much of the page the 3D canvas is responsible for: a picture with it, one without, and the difference. */
async function sceneShare(p) {
  const picture = async (visibility) => {
    await p.evaluate(`document.querySelector("canvas").style.visibility = ${JSON.stringify(visibility)}`);
    await p.evaluate("new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); setTimeout(r, 1000); })");
    return (await p.send("Page.captureScreenshot", { format: "png" })).data;
  };
  const shown = await picture("visible");
  const hidden = await picture("hidden");
  return p.evaluate(`(async () => {
    const pixels = async (data) => {
      const img = new Image();
      img.src = "data:image/png;base64," + data;
      await img.decode();
      const c = new OffscreenCanvas(img.width, img.height).getContext("2d");
      c.drawImage(img, 0, 0);
      return c.getImageData(0, 0, img.width, img.height).data;
    };
    const [a, b] = await Promise.all([pixels("${shown}"), pixels("${hidden}")]);
    let changed = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) changed++;
    return changed / (a.length / 4);
  })()`);
}

async function checkPage(cdp, origin, page, n) {
  const p = await openPage(cdp, origin + page.path);
  const problems = [];
  let note = "";
  if (!(await until(() => p.evaluate(`document.body.innerText.includes(${JSON.stringify(page.text)})`)))) problems.push(`"${page.text}" never showed`);
  if (page.canvas) {
    if (!(await until(() => p.evaluate(`document.querySelector("canvas")?.width > 0`)))) problems.push("the 3D scene never started");
    // Software drawing on a busy machine is slow to start, so look again before calling it empty.
    let share = 0;
    await until(async () => (share = await sceneShare(p)) >= 0.01, 20_000);
    note = ` (3D scene on ${Math.round(share * 100)}% of the page)`;
    if (share < 0.01) problems.push(`the 3D scene stayed empty (it changes ${(share * 100).toFixed(2)}% of the page)`);
  }
  for (const b of await p.blocked()) problems.push(`blocked by the policy: ${b}`);
  problems.push(...p.errors);
  await p.close();
  return { path: page.path, problems, note };
}

/** The policy has to be switched on for a clean run to mean anything. */
async function checkPolicyHolds(cdp, origin) {
  const p = await openPage(cdp, `${origin}/agents`);
  await until(() => p.evaluate(`document.readyState === "complete"`));
  await p.evaluate(`(() => { const s = document.createElement("script"); s.textContent = "window.__ran = true"; document.head.append(s); })()`);
  const elsewhere = await p.evaluate(`fetch("https://example.com/").then(() => "sent", () => "stopped")`);
  const rpc = await p.evaluate(`Promise.all(["https://sepolia.base.org/", "https://mainnet.base.org/"].map((u) => fetch(u, { method: "POST" }))).then(() => "sent", () => "stopped")`);
  const ran = await p.evaluate("window.__ran === true");
  await p.close();
  const problems = [];
  if (ran) problems.push("an inline script ran");
  if (elsewhere !== "stopped") problems.push("a request to an unlisted site was sent");
  if (rpc !== "sent") problems.push("the Base networks can't be reached");
  return { path: "the policy itself", problems };
}

await new Promise((r) => site.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${site.address().port}`;
const chrome = openChrome();
let failed = false;
try {
  const cdp = await connect(await chrome.socket);
  const results = await Promise.all([...PAGES.map((page, n) => checkPage(cdp, origin, page, n)), checkPolicyHolds(cdp, origin)]);
  for (const { path, problems, note = "" } of results) {
    console.log(`${problems.length ? "✗" : "✓"} ${path}${note}`);
    for (const x of problems) console.log(`    ${x}`);
    failed ||= problems.length > 0;
  }
  cdp.close();
} finally {
  await chrome.close();
  site.close();
}
process.exit(failed ? 1 : 0);
