// Reads .env from the repository's root, where .env.example and the README put it, then from this
// package's own folder. Variables that are already set (Railway) always win.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";

config({ path: [resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env"), resolve(process.cwd(), ".env")], quiet: true });
