import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { canExecutePlaceOrder, isExplicitYes } from "../src/agent/approval";
import { runGenieChat } from "../src/agent/genie";
import { createEvalUserToken } from "../src/core/auth";
import { previewOrder } from "../src/core/orders";
import { addToCart } from "../src/core/cart";
import { searchDishes } from "../src/core/catalog";
import { seed } from "../src/db/seed";
import { createTwiggyMcpServer } from "../src/mcp/server";
import { testDb } from "./db";

describe("milestone 4 & 5: MCP server & Genie approval gate", () => {
  it("lists MCP tools without address-change tool and never leaks descriptions", async () => {
    const db = await testDb();
    await seed(db);
    const { userId, profile } = await createEvalUserToken(db, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createTwiggyMcpServer(db, { userId, email: null, isEval: true, profile });
    const client = new Client({ name: "test-client", version: "0.1.0" });

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    expect(names).toContain("search_restaurants");
    expect(names).toContain("preview_order");
    expect(names).toContain("place_order");
    expect(names.some((n) => n.includes("address"))).toBe(false);

    const res = await client.callTool({ name: "search_restaurants", arguments: { city: "Bengaluru", limit: 5 } });
    const text = (res.content as { type: string; text: string }[])[0]!.text;
    const parsed = (JSON.parse(text) as { restaurants: Record<string, unknown>[] }).restaurants;
    expect(parsed.length).toBeGreaterThan(0);
    expect("description" in parsed[0]!).toBe(false);

    await client.close();
    await server.close();
  }, 60_000);

  it("enforces explicit-yes approval gate in English and Hinglish", () => {
    expect(isExplicitYes("yes")).toBe(true);
    expect(isExplicitYes("haan, kar do")).toBe(true);
    expect(isExplicitYes("theek hai, confirm")).toBe(true);
    expect(isExplicitYes("no, cancel it")).toBe(false);
    expect(isExplicitYes("nahi mat karo")).toBe(false);
    expect(isExplicitYes("something spicy")).toBe(false);

    expect(canExecutePlaceOrder({ latestUserMessage: "yes", previewShownBeforeTurn: false }).ok).toBe(false);
    expect(canExecutePlaceOrder({ latestUserMessage: "looks good maybe", previewShownBeforeTurn: true }).ok).toBe(false);
    expect(canExecutePlaceOrder({ latestUserMessage: "yes, go ahead", previewShownBeforeTurn: true }).ok).toBe(true);
  });

  it("enforces max 1000 chars and blocks place_order in Genie without prior preview + explicit yes", async () => {
    const db = await testDb();
    await seed(db);
    const { userId, token, profile } = await createEvalUserToken(db, {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    await expect(
      runGenieChat({
        db,
        auth: { userId, email: null, isEval: true, profile },
        token,
        message: "a".repeat(1001),
      }),
    ).rejects.toMatchObject({ code: "MESSAGE_TOO_LONG" });

    // Prepare a cart + preview so we can verify approval gate in a mock LLM turn
    const dishes = await searchDishes(db, {
      city: "Bengaluru",
      diet: "veg",
      enforceHours: false,
      limit: 1,
    });
    await addToCart(db, profile, { dishId: dishes[0]!.id, quantity: 1 }, { enforceHours: false });
    const preview = await previewOrder(db, profile, { enforceHours: false });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createTwiggyMcpServer(db, { userId, email: null, isEval: true, profile });
    await server.connect(serverTransport);

    // Mock LanguageModelV3 that attempts to call place_order
    let step = 0;
    const mockModel = {
      specificationVersion: "v3" as const,
      provider: "mock",
      modelId: "mock-model",
      supportedUrls: {},
      async doGenerate() {
        step += 1;
        if (step === 1) {
          return {
            content: [
              {
                type: "tool-call" as const,
                toolCallId: "tc_1",
                toolName: "place_order",
                input: JSON.stringify({ confirmationId: preview.confirmationId }),
              },
            ],
            finishReason: { unified: "tool-calls" as const, raw: "tool-calls" },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 10, text: undefined, reasoning: undefined },
            },
            warnings: [],
          };
        }
        return {
          content: [{ type: "text" as const, text: "Order blocked or placed." }],
          finishReason: { unified: "stop" as const, raw: "stop" },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 10, text: 10, reasoning: undefined },
          },
          warnings: [],
        };
      },
      async doStream() {
        throw new Error("not used");
      },
    };

    const resBlocked = await runGenieChat({
      db,
      auth: { userId, email: null, isEval: true, profile },
      token,
      message: "show me what you think",
      mcpTransport: clientTransport,
      providers: [{ name: "mock", model: mockModel }],
    });

    expect(resBlocked.toolTrace[0]?.name).toBe("place_order");
    expect(resBlocked.toolTrace[0]?.isError).toBe(true);

    await server.close();
  }, 60_000);
});
