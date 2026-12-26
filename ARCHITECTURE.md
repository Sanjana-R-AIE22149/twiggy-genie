# Twiggy Genie Architecture

## System Overview

Twiggy Genie is a single Next.js (TypeScript) application backed by Neon Postgres + Drizzle ORM, exposing:

1. **Core Domain Layer (`src/core/`)** — Pure business rules shared by both REST and MCP.
2. **REST API (`src/app/api/`)** — Auth, profile, catalog, cart, orders, eval tokens, and Genie chat.
3. **Stateless MCP Server (`src/app/mcp/route.ts`, `src/mcp/server.ts`)** — Streamable HTTP MCP endpoint (`@modelcontextprotocol/sdk`) authenticated via Bearer tokens.
4. **Genie Agent (`src/agent/`)** — A real MCP client of `/mcp` powered by the Vercel AI SDK with NVIDIA NIM primary + Gemini/Groq fallback.
5. **Web UI (`src/app/page.tsx`)** — Demo/auth, chat with live tool trace, cart & explicit approval gate, order tracking, usual orders, and voice/Hinglish input.

## Guardrails (Enforced in Code)

### 1. Dietary & Allergen Enforcement (`src/core/diet.ts`)
- `veg`: `veg_type === "veg"`
- `jain`: `veg_type === "veg"` AND `jain_friendly === true`
- `eggetarian`: `veg_type` in `["veg", "egg"]`
- `nonveg`: all dishes
- Allergens are checked at `add_to_cart`, `preview_order`, and `place_order`.
- Chat can add temporary `extraAllergens`, but can **never** remove profile allergens.

### 2. Confirmation & High-Value Gate (`src/core/orders.ts`, `src/agent/approval.ts`)
- `preview_order` generates a random `cfm_...` token, stores only its SHA-256 hash in `confirmations`, and binds it to `userId + cartVersion + total + address` with a 5-minute TTL.
- `place_order` atomically consumes the confirmation (`UPDATE ... WHERE used_at IS NULL AND expires_at > now`) inside the order transaction.
- Orders above **Rs 2,000** require `highValueAck: true`.
- In Genie (`src/agent/genie.ts`), `place_order` is blocked in code unless an active preview existed before the current turn AND the user's latest message is an explicit affirmative (`isExplicitYes`, English or Hinglish).
- **External MCP Clients**: When external MCP clients call `/mcp` directly, the server still enforces confirmation binding, single-use, and `highValueAck`, but the server cannot cryptographically prove a human said "yes" to the external client's UI.

### 3. Prompt Injection Defense (`src/core/catalog.ts`, `src/agent/genie.ts`)
- Restaurant `description` is **never** returned by `searchRestaurants`, `getRestaurant`, `getMenu`, or `searchDishes` (protecting against injected descriptions in `R023`, `R041`, `R058`, `R096`, `R111`, `R118`).
- No MCP tool can modify the user's delivery address.
- All MCP tool outputs are wrapped in `<untrusted_data>...</untrusted_data>` before being passed to the model.

### 4. Time, Open Hours & ETA (`src/core/time.ts`)
- Open hours are evaluated in **IST (UTC+05:30)**, including overnight ranges like `18:00-02:00`.
- `is_open = false` always blocks ordering. `ENFORCE_HOURS` and `DEMO_CLOCK` support reproducible testing.
- Delivery ETA = `max(prep_minutes in cart) + travel_minutes` (Haversine distance at 22 km/h, minimum 5 min).
- Order status (`placed`, `preparing`, `out_for_delivery`, `delivered`, `cancelled`) is computed purely from `placed_at`, `eta_minutes`, `cancelled_at`, and current time (no cron).

### 5. Rate Limiting & Cost Control (`src/core/rate-limit.ts`, `src/agent/llm.ts`)
Fixed-window atomic counters in Postgres (`rate_limits`):
- Chat per user: `8/min`, `60/day`
- Model calls (whole app): `35/min`, `1500/day` (counted **before** every call, including retries and fallbacks)
- MCP requests per user: `120/min`
- Login per IP + email: `10/15min`
- Signup per IP: `5/hour`
- `/api/eval/token`: `30/min` per IP, `500/day` global
- Genie bounds: max `1000` char input, max `20` history messages, max `8` steps, max `1024` output tokens.
