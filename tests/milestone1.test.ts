import { count, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { consume, RULES } from "../src/core/rate-limit";
import { dishes, restaurants } from "../src/db/schema";
import { seed } from "../src/db/seed";
import { testDb } from "./db";

describe("seed", () => {
  it("loads the dataset and can run twice", async () => {
    const db = await testDb();
    await seed(db);
    await seed(db);
    expect((await db.select({ n: count() }).from(restaurants))[0]!.n).toBe(120);
    expect((await db.select({ n: count() }).from(dishes))[0]!.n).toBe(3000);
    const [first] = await db.select().from(dishes).where(eq(dishes.id, "D0001"));
    expect(first!.restaurantId).toBe("R001");
  }, 60_000);
});

describe("rate limit", () => {
  const at = new Date("2026-01-01T12:00:10Z");

  it("blocks over the limit and resets in the next window", async () => {
    const db = await testDb();
    const rules = [{ key: "t", limit: 2, windowSeconds: 60 }];
    expect((await consume(db, rules, at)).ok).toBe(true);
    expect((await consume(db, rules, at)).ok).toBe(true);
    expect(await consume(db, rules, at)).toEqual({ ok: false, retryAfterSeconds: 50 });
    expect((await consume(db, rules, new Date("2026-01-01T12:01:00Z"))).ok).toBe(true);
  });

  it("holds under parallel requests", async () => {
    const db = await testDb();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => consume(db, RULES.chat("u1"), at)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(8);
  });
});
