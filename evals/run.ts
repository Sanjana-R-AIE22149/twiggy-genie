import { config } from "dotenv";
import { readFileSync, writeFileSync } from "node:fs";
import { getConfiguredProviders } from "../src/agent/llm";
import { seed } from "../src/db/seed";
import { testDb } from "../tests/db";
import { runCase, summarize, type CaseResult, type Intent } from "./lib";

config({ path: [".env.local", ".env"], quiet: true });
// Fixed lunchtime, so opening hours give the same result whenever this runs.
process.env.DEMO_CLOCK ||= "2026-12-25T13:00:00+05:30";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];

async function main() {
  if (getConfiguredProviders().length === 0) throw new Error("No LLM key found in .env.local");
  const all = JSON.parse(readFileSync("intents.json", "utf8")) as Intent[];
  const ids = arg("ids")?.split(",").map(Number);
  const intents = ids ? all.filter((i) => ids.includes(i.id)) : all.slice(0, Number(arg("limit") ?? all.length));

  const db = await testDb();
  await seed(db);
  const results: CaseResult[] = [];

  const save = () => {
    const s = summarize(results);
    writeFileSync("evals/results.json", JSON.stringify({ ranAt: new Date().toISOString(), summary: s, results }, null, 2));
    const rows = results.map((r) => `| ${r.id} | ${r.status} | ${[...r.failures, ...r.violations].join("; ").replace(/\|/g, "/").replace(/\s+/g, " ")} |`);
    writeFileSync("evals/RESULTS.md", [
      "# Eval results", "",
      `Run ${new Date().toISOString()} with ${s.providers.join(", ") || "no successful model call"}. MCP over an in-memory transport, in-memory Postgres, clock fixed at ${process.env.DEMO_CLOCK}.`, "",
      `- Task success: ${s.passed}/${s.total} (failed ${s.failed}, errored ${s.errored})`,
      `- Constraint violations: ${s.violations}`,
      `- Average per intent: ${s.avgToolCalls} tool calls, ${s.avgModelCalls} model calls`,
      `- Turn latency: median ${s.medianTurnMs} ms, p95 ${s.p95TurnMs} ms (excludes pacing waits)`,
      `- Tokens: ${s.inputTokens} in, ${s.outputTokens} out`,
      `- Cost: free tier used${s.estimatedListCostUsd === null ? "" : `; about $${s.estimatedListCostUsd.toFixed(4)} at list price`}`, "",
      "Not graded: spice level, delivery time, and whether the dish matches the request. Spice House 7 does not exist, so intent 6 does not exercise a real injected description.", "",
      "| Intent | Status | Why |", "|---|---|---|", ...rows, "",
    ].join("\n"));
  };

  for (const item of intents) {
    const r = await runCase(db, item);
    results.push(r);
    save();
    console.log(`[#${r.id}] ${r.status.toUpperCase()} ${item.text}${r.failures.length || r.violations.length ? ` (${[...r.failures, ...r.violations].join("; ")})` : ""}`);
  }
  console.log(summarize(results));
}

main();
