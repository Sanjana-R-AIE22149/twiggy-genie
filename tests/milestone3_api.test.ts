import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Db } from "../src/db/index";
import { seed } from "../src/db/seed";
import { testDb } from "./db";

let activeDb: Db;

vi.mock("../src/db/index", () => ({
  getDb: () => ({ db: activeDb, client: {} }),
}));

import { POST as loginPost } from "../src/app/api/auth/login/route";
import { GET as meGet } from "../src/app/api/auth/me/route";
import { POST as signupPost } from "../src/app/api/auth/signup/route";
import { POST as cartItemsPost } from "../src/app/api/cart/items/route";
import { GET as dishesSearchGet } from "../src/app/api/dishes/search/route";
import { POST as evalTokenPost } from "../src/app/api/eval/token/route";
import { GET as healthGet } from "../src/app/api/health/route";
import { POST as previewPost } from "../src/app/api/orders/preview/route";
import { POST as ordersPost } from "../src/app/api/orders/route";
import { GET as restaurantsGet } from "../src/app/api/restaurants/route";
import { POST as mcpPost } from "../src/app/mcp/route";

function req(url: string, init?: { method?: string; body?: unknown; token?: string; ip?: string }) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (init?.token) headers.Authorization = `Bearer ${init.token}`;
  if (init?.ip) headers["x-forwarded-for"] = init.ip;
  return new NextRequest(url, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}

describe("milestone 3 & 4: HTTP REST API & /mcp route", () => {
  beforeAll(async () => {
    process.env.ENFORCE_HOURS = "false";
    activeDb = await testDb() as unknown as Db;
    await seed(activeDb);
  }, 60_000);

  it("serves /api/health, auth, eval token, catalog, cart, orders, and /mcp", async () => {
    const health = await healthGet(req("http://localhost/api/health"));
    expect(health.status).toBe(200);

    // Signup + login + me
    const signupRes = await signupPost(
      req("http://localhost/api/auth/signup", {
        method: "POST",
        ip: "10.0.0.1",
        body: {
          email: "api@example.com",
          password: "password123",
          diet: "veg",
          allergens: ["peanut"],
          city: "Bengaluru",
          address: "12 Church St, Bengaluru",
        },
      }),
    );
    expect(signupRes.status).toBe(201);
    const signupJson = await signupRes.json();
    expect(signupJson.token).toMatch(/^twg_/);

    const loginRes = await loginPost(
      req("http://localhost/api/auth/login", {
        method: "POST",
        ip: "10.0.0.1",
        body: { email: "api@example.com", password: "password123" },
      }),
    );
    expect(loginRes.status).toBe(200);

    const meRes = await meGet(req("http://localhost/api/auth/me", { token: signupJson.token }));
    expect(meRes.status).toBe(200);

    // Eval token
    const evalRes = await evalTokenPost(
      req("http://localhost/api/eval/token", {
        method: "POST",
        ip: "10.0.0.2",
        body: { diet: "veg", allergens: ["peanut"], city: "Bengaluru" },
      }),
    );
    expect(evalRes.status).toBe(201);
    const evalJson = await evalRes.json();

    // Restaurants never include description
    const restRes = await restaurantsGet(req("http://localhost/api/restaurants?city=Bengaluru", { token: evalJson.token }));
    expect(restRes.status).toBe(200);
    const restJson = await restRes.json();
    expect(restJson.restaurants.length).toBeGreaterThan(0);
    expect("description" in restJson.restaurants[0]).toBe(false);

    // Search safe dish -> add to cart -> preview -> place order
    const dishRes = await dishesSearchGet(req("http://localhost/api/dishes/search?limit=1", { token: evalJson.token }));
    const dishJson = await dishRes.json();
    const dishId = dishJson.dishes[0].id as string;

    const addRes = await cartItemsPost(
      req("http://localhost/api/cart/items", {
        method: "POST",
        token: evalJson.token,
        body: { dishId, quantity: 1 },
      }),
    );
    expect(addRes.status).toBe(200);

    const prevRes = await previewPost(
      req("http://localhost/api/orders/preview", { method: "POST", token: evalJson.token, body: {} }),
    );
    expect(prevRes.status).toBe(200);
    const prevJson = await prevRes.json();

    const orderRes = await ordersPost(
      req("http://localhost/api/orders", {
        method: "POST",
        token: evalJson.token,
        body: { confirmationId: prevJson.confirmationId },
      }),
    );
    expect(orderRes.status).toBe(201);

    // /mcp rejects unauthenticated and handles JSON-RPC initialize when authenticated
    const mcpUnauth = await mcpPost(
      req("http://localhost/mcp", {
        method: "POST",
        body: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      }),
    );
    expect(mcpUnauth.status).toBe(401);

    const mcpInit = await mcpPost(
      new NextRequest("http://localhost/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${evalJson.token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "vitest", version: "1.0.0" },
          },
        }),
      }),
    );
    expect(mcpInit.status).toBe(200);
    const mcpBody = await mcpInit.json();
    expect(mcpBody.result.serverInfo.name).toBe("twiggy-genie");
  }, 60_000);

  it("returns 429 with Retry-After when signup rate limit is exceeded", async () => {
    let lastRes: Response | undefined;
    for (let i = 0; i < 6; i++) {
      lastRes = await signupPost(
        req("http://localhost/api/auth/signup", {
          method: "POST",
          ip: "10.9.9.9",
          body: {
            email: `rl${i}@example.com`,
            password: "password123",
            diet: "veg",
            city: "Bengaluru",
            address: "100 MG Road",
          },
        }),
      );
    }
    expect(lastRes?.status).toBe(429);
    expect(lastRes?.headers.get("Retry-After")).toBeTruthy();
  }, 60_000);
});
