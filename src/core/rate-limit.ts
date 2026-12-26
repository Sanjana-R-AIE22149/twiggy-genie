import { sql } from "drizzle-orm";
import type { Db } from "../db/index";
import { rateLimits } from "../db/schema";

export type Rule = { key: string; limit: number; windowSeconds: number };
export type RateResult = { ok: true } | { ok: false; retryAfterSeconds: number };

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;

// Shorter windows come first, so a burst rejected there does not use up the daily quota.
export const RULES = {
  chat: (userId: string): Rule[] => [
    { key: `chat:m:${userId}`, limit: 8, windowSeconds: MINUTE },
    { key: `chat:d:${userId}`, limit: 60, windowSeconds: DAY },
  ],
  modelCall: (): Rule[] => [
    { key: "llm:m", limit: 35, windowSeconds: MINUTE },
    { key: "llm:d", limit: 1500, windowSeconds: DAY },
  ],
  mcp: (userId: string): Rule[] => [{ key: `mcp:${userId}`, limit: 120, windowSeconds: MINUTE }],
  login: (ip: string, email: string): Rule[] => [
    { key: `login:${ip}:${email.toLowerCase()}`, limit: 10, windowSeconds: 15 * MINUTE },
  ],
  signup: (ip: string): Rule[] => [{ key: `signup:${ip}`, limit: 5, windowSeconds: HOUR }],
  evalToken: (ip: string): Rule[] => [
    { key: `eval:m:${ip}`, limit: 30, windowSeconds: MINUTE },
    { key: "eval:d", limit: 500, windowSeconds: DAY },
  ],
};

// Fixed-window counter. The upsert is atomic, so parallel serverless instances cannot overshoot.
export async function consume(db: Db, rules: Rule[], now = new Date()): Promise<RateResult> {
  for (const rule of rules) {
    const size = rule.windowSeconds * 1000;
    const windowStart = new Date(Math.floor(now.getTime() / size) * size);
    const [row] = await db
      .insert(rateLimits)
      .values({ key: rule.key, windowStart, count: 1 })
      .onConflictDoUpdate({
        target: [rateLimits.key, rateLimits.windowStart],
        set: { count: sql`${rateLimits.count} + 1` },
      })
      .returning({ count: rateLimits.count });
    if (row!.count > rule.limit) {
      return { ok: false, retryAfterSeconds: Math.ceil((windowStart.getTime() + size - now.getTime()) / 1000) };
    }
  }
  return { ok: true };
}
