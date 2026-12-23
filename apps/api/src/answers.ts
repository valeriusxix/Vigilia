// The secret that opens one stored answer. The API keeps only its hash, so a copy of the database
// file does not hand out working keys.
import { createHash, randomBytes } from "node:crypto";

export const newAnswerKey = (): string => randomBytes(32).toString("base64url");
export const newSalt = (): string => `0x${randomBytes(32).toString("hex")}`;
export const hashAnswerKey = (key: string): string => createHash("sha256").update(key).digest("hex");
