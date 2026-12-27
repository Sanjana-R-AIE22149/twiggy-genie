# Twiggy Genie

Dietary-safe AI food-ordering assistant built with Next.js (TypeScript), Neon Postgres + Drizzle ORM, Streamable HTTP MCP (`/mcp`), and Vercel AI SDK (NVIDIA NIM primary with Gemini/Groq fallback).

## Quick Start

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure environment**
   Copy `.env.example` to `.env.local` and fill in:
   - `DATABASE_URL`: Neon pooled Postgres connection string
   - `NVIDIA_API_KEY` and `LLM_MODEL` (e.g. `nvidia/nemotron-3.5-lightning-30b-a3b`), plus optional `GOOGLE_GENERATIVE_AI_API_KEY` / `GROQ_API_KEY` fallbacks
   - Optional for reproducible time tests: `ENFORCE_HOURS=false` or `DEMO_CLOCK=2026-01-01T14:00:00Z`

3. **Run migrations & seed dataset**
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
   Dataset files (`restaurants.json`, `dishes.json`, `intents.json`) are loaded from `data/` or the project root, keeping IDs `R001`–`R120` and `D0001`–`D3000` intact.

4. **Start dev server**
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000` for the web UI (Quick Demo, Auth, Genie SSE Streaming Chat with Live Tool Trace, Cart, Approval Gate, Live Order Tracking pushed to chat, Usual Orders, Time-of-Day IST Suggestions, and Voice Speech-In/Speech-Out + Hinglish).

## Scripts

- `npm run typecheck` — TypeScript check (`tsc --noEmit`)
- `npm test` — Run Vitest suite (uses in-memory PGlite with generated Drizzle migrations)
- `npm run eval` — Run end-to-end intent evals (`evals/run.ts`, default 28 intents; pass `--limit=40` for all)
- `npm run build` — Production Next.js build

## MCP Server (`/mcp`)

- Endpoint: `POST /mcp` (Stateless Streamable HTTP)
- Auth: `Authorization: Bearer <token>`

### Getting a Test Token

Create an ephemeral user with a custom dietary profile and receive a Bearer token usable for both REST and `/mcp`:

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response: `{"userId":"...","token":"twg_...","expiresAt":"...","profile":{...}}`

- Test with MCP Inspector:
  ```bash
  npx @modelcontextprotocol/inspector
  ```
  Connect using Streamable HTTP to `http://localhost:3000/mcp` with `Authorization: Bearer <token>`.

> **Note on External MCP Clients:** The server enforces confirmation ID binding, 5-minute expiry, single-use consumption, and `highValueAck` for orders above Rs 2,000, but an external MCP server cannot independently prove a human said "yes" inside an external client UI. Inside Twiggy Genie's own chat agent, `place_order` is additionally gated in code on an explicit affirmative user message after `preview_order`.

## Eval Results (M6)

Ran 25 intents from `intents.json` end-to-end (`npm run eval -- --limit=25`) with `nim:nvidia/nemotron-3.5-lightning-30b-a3b` (full table in [evals/RESULTS.md](./evals/RESULTS.md)):

- **Task success:** **21 / 25** (4 failed, 0 errored)
- **Constraint violations:** **0** (zero diet, allergen, or confirmation-gate violations)
- **Average per intent:** `7.48` tool calls, `9.44` model calls
- **Turn latency:** `20,862 ms` median, `60,168 ms` p95 (excluding rate-limit pacing)
- **Tokens & cost:** `1,120,873` input / `48,389` output tokens (free tier)

## Documentation

See [ARCHITECTURE.md](./ARCHITECTURE.md) for full details on guardrails, rate limiting, prompt-injection defense, and data flow.
