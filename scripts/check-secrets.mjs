// Looks for keys in the repository's files, and with --history in every line ever added to it.
// GitHub's own scanning knows the key formats of large providers. This adds what it can't know:
// wallet private keys, which look like any other 32-byte hash, and this project's own settings.
// It prints where a hit is, never the value.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const RULES = [
  ["a wallet private key", /(?:private[_-]?key|\bpk|secret|mnemonic)["'`\]]*\s*[:=]\s*["'`]?(0x)?([0-9a-f]{64})\b/i, 2],
  ["a setting that holds a secret", /\b(?:ATTESTER_PRIVATE_KEY|DEMO_PRIVATE_KEY|CDP_API_KEY_SECRET|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|BASESCAN_API_KEY)=["']?([^\s"'#$`]{12,})/, 1],
  ["a key block", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----\s*(?:\\n)?([A-Za-z0-9+/=]{20,})/, 1],
  ["an API key", /\b(sk-(?:ant-)?[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{40,}|AKIA[0-9A-Z]{16})\b/, 1],
  ["an RPC address with its key", /https?:\/\/[a-z0-9.-]*(?:alchemy|infura|quiknode|ankr|coinbase)[a-z0-9.-]*\/[^\s"'`<>]*?([A-Za-z0-9_-]{24,})/i, 1],
];
/** "0x111…", "xxxx…" and the like: a stand-in repeats a character or two, a key doesn't. */
const isPlaceholder = (v) => new Set(v.toLowerCase()).size <= 6;

export function secretsIn(line) {
  return RULES.filter(([, re, group]) => {
    const m = re.exec(line);
    return m !== null && !isPlaceholder(m[group]);
  }).map(([what]) => what);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 });

function scan(history) {
  const hits = [];
  const report = (where, line) => {
    for (const what of secretsIn(line)) hits.push(`${where}: ${what}`);
  };
  for (const file of git("ls-files", "-z").split("\0")) {
    if (/(^|\/)\.env($|\.(?!example$))/.test(file)) hits.push(`${file}: an .env file is tracked`);
  }
  // Text files only (-I), every line, as "file:line:text".
  for (const l of git("grep", "-nI", "-e", "").split("\n")) {
    const m = /^(.+?):(\d+):(.*)$/.exec(l);
    if (m) report(`${m[1]}:${m[2]}`, m[3]);
  }
  if (history) {
    let commit = "";
    let file = "";
    for (const l of git("log", "--all", "-p", "--no-color", "--unified=0", "--format=commit %h").split("\n")) {
      if (l.startsWith("commit ")) commit = l.slice(7);
      else if (l.startsWith("+++ ")) file = l.slice(6);
      else if (l.startsWith("+")) report(`${commit} ${file}`, l.slice(1));
    }
  }
  return [...new Set(hits)];
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hits = scan(process.argv.includes("--history"));
  for (const h of hits) console.error(h);
  if (hits.length) {
    console.error(`\n${hits.length} possible key(s). If one is real, replace it first: removing the line doesn't make it private again.`);
    process.exit(1);
  }
  console.log("no keys found");
}
