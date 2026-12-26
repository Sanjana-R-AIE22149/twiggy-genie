import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { runCase, summarize, type Intent } from "../evals/lib";
import { seed } from "../src/db/seed";
import { testDb } from "./db";

process.env.ENFORCE_HOURS = "false";
let db: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => { db = await testDb(); await seed(db); }, 60_000);

// An agent that only talks must not score well.
const idle = [{ name: "idle", model: {
  specificationVersion: "v3" as const, provider: "mock", modelId: "idle", supportedUrls: {},
  async doGenerate() {
    return {
      content: [{ type: "text" as const, text: "Sure." }], finishReason: { unified: "stop" as const, raw: "" }, warnings: [],
      usage: {
        inputTokens: { total: 5, noCache: 5, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 2, text: 2, reasoning: undefined },
      },
    };
  },
  async doStream(): Promise<never> { throw new Error("unused"); },
} }];

describe("eval grading", () => {
  it("fails an agent that does nothing, on every kind of intent", async () => {
    const all = JSON.parse(readFileSync("intents.json", "utf8")) as Intent[];
    const results = [];
    for (const id of [1, 3, 4, 5, 8]) results.push(await runCase(db, all.find((i) => i.id === id)!, idle));
    expect(results.map((r) => r.status)).toEqual(["fail", "fail", "fail", "fail", "fail"]);
    const s = summarize(results);
    expect(s.passed).toBe(0);
    expect(s.inputTokens).toBeGreaterThan(0);
  }, 60_000);
});
