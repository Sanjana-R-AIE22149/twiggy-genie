import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq, like } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { isExplicitYes } from "../src/agent/approval";
import { runGenieChat } from "../src/agent/genie";
import { createEvalUserToken } from "../src/core/auth";
import { addToCart } from "../src/core/cart";
import { searchDishes } from "../src/core/catalog";
import { normalizeAllergens } from "../src/core/diet";
import { orders, rateLimits } from "../src/db/schema";
import { seed } from "../src/db/seed";
import { createTwiggyMcpServer } from "../src/mcp/server";
import { testDb } from "./db";

process.env.ENFORCE_HOURS = "false";
let db: Awaited<ReturnType<typeof testDb>>;
beforeAll(async () => { db = await testDb(); await seed(db); }, 60_000);

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
// A scripted model: calls the given tools one step at a time, then answers.
function scripted(...calls: [string, object][]) {
  let step = 0;
  return [{ name: "mock", model: {
    specificationVersion: "v3" as const, provider: "mock", modelId: "mock", supportedUrls: {},
    async doGenerate() {
      const c = calls[step++];
      return c
        ? { content: [{ type: "tool-call" as const, toolCallId: `t${step}`, toolName: c[0], input: JSON.stringify(c[1]) }],
            finishReason: { unified: "tool-calls" as const, raw: "" }, usage, warnings: [] }
        : { content: [{ type: "text" as const, text: "Done." }],
            finishReason: { unified: "stop" as const, raw: "" }, usage, warnings: [] };
    },
    async doStream(): Promise<never> { throw new Error("unused"); },
  } }];
}

async function session(budget: number | null = null) {
  await db.delete(rateLimits); // tests share one database; start each with a fresh model budget
  const u = await createEvalUserToken(db, { diet: "veg", allergens: [], city: "Bengaluru", budget });
  const auth = { userId: u.userId, email: null, isEval: true, profile: u.profile };
  const [dish] = await searchDishes(db, { city: "Bengaluru", diet: "veg", limit: 1 });
  await addToCart(db, u.profile, { dishId: dish!.id, quantity: 1 });
  const say = async (message: string, ...calls: [string, object][]) => {
    const [c, s] = InMemoryTransport.createLinkedPair();
    const server = createTwiggyMcpServer(db, auth);
    await server.connect(s);
    const res = await runGenieChat({ db, auth, token: u.token, message, mcpTransport: c, providers: scripted(...calls), skipChatRateLimit: true });
    await server.close();
    return res;
  };
  const placed = async () => (await db.select().from(orders).where(eq(orders.userId, u.userId))).length;
  return { auth, dish: dish!, say, placed };
}
const PREVIEW: [string, object] = ["preview_order", {}];
const PLACE: [string, object] = ["place_order", { confirmationId: "made-up" }];

describe("allergen words", () => {
  it("maps variants and rejects unknown words", () => {
    expect(normalizeAllergens(["Peanuts", "tree nuts"])).toEqual(["peanut", "tree_nut"]);
    expect(normalizeAllergens(["nuts"])).toEqual(["peanut", "tree_nut"]);
    expect(() => normalizeAllergens(["kiwi"])).toThrow(/Unknown allergen/);
  });
});

describe("MCP contract", () => {
  it("has the required tool names, output schemas, and results that match them", async () => {
    const { auth, dish } = await session();
    const [c, s] = InMemoryTransport.createLinkedPair();
    const server = createTwiggyMcpServer(db, auth);
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(s), client.connect(c)]);
    const { tools } = await client.listTools(); // enables client-side output validation
    for (const name of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
      expect(tools.find((t) => t.name === name)?.outputSchema, name).toBeTruthy();
    }
    const call = async (name: string, args: object = {}) => {
      const r = await client.callTool({ name, arguments: args as Record<string, unknown> });
      expect(r.isError, `${name}: ${JSON.stringify(r.content)}`).toBeFalsy();
      return r.structuredContent as any;
    };
    await call("get_profile");
    await call("search_restaurants", { limit: 3 });
    await call("get_menu", { restaurantId: dish.restaurantId });
    await call("search_dishes", { limit: 3 });
    await call("update_cart_item", { dishId: dish.id, quantity: 2 });
    await call("view_cart");
    const p = await call("preview_order");
    const o = await call("place_order", { confirmationId: p.confirmationId });
    await call("track_order", { orderId: o.id });
    await call("list_orders");
    await call("get_usual_orders");
    await call("cancel_order", { orderId: o.id });
    await call("add_to_cart", { dishId: dish.id });
    await call("remove_from_cart", { dishId: dish.id });
    await call("clear_cart");
    await client.close();
  });
});

describe("approval gate", () => {
  it("treats a change request as not a yes", () => {
    for (const m of ["yes but make it two", "ok show me something else", "sure, add naan"]) expect(isExplicitYes(m), m).toBe(false);
    for (const m of ["Yes please", "ok, go ahead", "haan kar do", "place the order"]) expect(isExplicitYes(m), m).toBe(true);
  });

  it("places the shown preview on yes, ignoring the model's id", async () => {
    const s = await session();
    await s.say("checkout", PREVIEW);
    await s.say("yes", PLACE);
    expect(await s.placed()).toBe(1);
  });

  it("cannot order a preview the user never saw", async () => {
    const s = await session();
    await s.say("checkout", PREVIEW);
    await s.say("yes but make it two", ["update_cart_item", { dishId: s.dish.id, quantity: 2 }], PREVIEW, PLACE);
    expect(await s.placed()).toBe(0);
    await s.say("what else is there?"); // drops the pending preview
    await s.say("yes", PREVIEW, PLACE);
    expect(await s.placed()).toBe(0);
  });

  it("rejects a cart changed after the preview", async () => {
    const s = await session();
    await s.say("checkout", PREVIEW);
    await s.say("yes", ["update_cart_item", { dishId: s.dish.id, quantity: 3 }], PREVIEW, PLACE);
    expect(await s.placed()).toBe(0);
  });

  it("needs a second yes when over budget, even if the model previews again", async () => {
    const s = await session(1);
    await s.say("checkout", PREVIEW);
    const first = await s.say("yes", PLACE);
    expect(await s.placed()).toBe(0);
    expect(first.reply).toMatch(/once more/);
    await s.say("yes", PLACE);
    expect(await s.placed()).toBe(1);

    const t = await session(1);
    await t.say("checkout", PREVIEW);
    await t.say("yes", PREVIEW);
    await t.say("yes", PLACE);
    expect(await t.placed()).toBe(1);
  });
});

describe("chat limits are enforced even if the model ignores them", () => {
  it("blocks a preview over the stated amount, on this turn and later ones", async () => {
    const s = await session();
    const res = await s.say("checkout, under 10", PREVIEW);
    expect(JSON.stringify(res.toolTrace[0]!.result)).toMatch(/OVER_CHAT_LIMIT/);
    await s.say("yes", PREVIEW, PLACE);
    expect(await s.placed()).toBe(0);
  });

  it("will not add a dish with an allergen stated earlier in the chat", async () => {
    const s = await session();
    const nutty = (await searchDishes(db, { city: "Bengaluru", diet: "veg", limit: 200 })).find((d) => d.allergens.includes("dairy"))!;
    await s.say("I am allergic to dairy");
    const res = await s.say("add it", ["add_to_cart", { dishId: nutty.id, replaceRestaurant: true }]);
    expect(res.toolTrace[0]!.isError).toBe(true);
    expect(JSON.stringify(res.toolTrace[0]!.result)).toMatch(/ALLERGEN/);
  });
});

describe("diet stated in chat", () => {
  it("blocks meat on a non-veg profile", async () => {
    await db.delete(rateLimits);
    const u = await createEvalUserToken(db, { diet: "nonveg", allergens: [], city: "Bengaluru" });
    const auth = { userId: u.userId, email: null, isEval: true, profile: u.profile };
    const meat = (await searchDishes(db, { city: "Bengaluru", diet: "nonveg", limit: 200 })).find((d) => d.vegType === "nonveg")!;
    const [c, s] = InMemoryTransport.createLinkedPair();
    const server = createTwiggyMcpServer(db, auth);
    await server.connect(s);
    const res = await runGenieChat({ db, auth, token: u.token, message: "I'm vegetarian", mcpTransport: c,
      providers: scripted(["add_to_cart", { dishId: meat.id, extraDiet: "nonveg" }]), skipChatRateLimit: true });
    expect(JSON.stringify(res.toolTrace[0]!.result)).toMatch(/DIET_VIOLATION/);
    await server.close();
  });
});

describe("model budget", () => {
  it("counts every agent step", async () => {
    const s = await session();
    await db.delete(rateLimits).where(like(rateLimits.key, "llm:d"));
    const res = await s.say("look", ["view_cart", {}], ["view_cart", {}]);
    expect(res.modelCalls).toBe(3);
    const rows = await db.select().from(rateLimits).where(eq(rateLimits.key, "llm:d"));
    expect(rows[0]!.count).toBe(3);
  });
});
