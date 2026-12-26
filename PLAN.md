# Twiggy Genie: build plan

## Free stack
One Next.js (TypeScript) app on Vercel Hobby (UI, REST API, MCP at /mcp, Genie), Neon Postgres + Drizzle,
MCP TypeScript SDK v2 with Zod 4, Vercel AI SDK, NVIDIA NIM (primary, via @ai-sdk/openai-compatible, base URL https://integrate.api.nvidia.com/v1,
NVIDIA_API_KEY, model set by LLM_MODEL) with Gemini or Groq as fallback, Vitest.
NIM free endpoints are for testing and evaluation, about 40 requests/minute: retry on 429 with backoff.

## Layout
data/ (dataset), src/core/ (all rules), src/db/, src/app/api/, src/app/mcp/, src/agent/, evals/, tests/
REST and MCP both call src/core. Genie is a real MCP client of /mcp.

## Guardrails (in code)
- veg = veg only; jain = veg AND jain_friendly; eggetarian = veg + egg; nonveg = all.
- Allergens checked at add_to_cart, preview_order, place_order. Chat can add restrictions, never remove profile ones.
- Confirmation id: random, stored hashed, bound to user + cart version + total + address, 5 min expiry, single use, consumed in the order transaction.
- Above Rs 2000: separate acknowledgement.
- Genie blocks place_order unless the user's latest message after the preview is an explicit yes.
- External MCP clients: the server cannot prove a human said yes. Document this.
- No tool changes the address. Restaurant descriptions are not sent to the model. All dataset strings are untrusted.

## Rate limiting and cost control (src/core/rate-limit.ts, counters in Postgres)
| Scope | Limit |
|---|---|
| Chat messages per user | 8 per minute, 60 per day |
| Model calls, whole app | 35 per minute, 1500 per day |
| MCP requests per token | 120 per minute |
| Login per IP + email | 10 per 15 minutes |
| Signup per IP | 5 per hour |
| /api/eval/token per IP | 30 per minute, 500 per day for everyone |
- Also in Genie: chat input max 1000 characters, max 8 agent steps per message, max 1024 output tokens, only the last 20 messages sent.
- Every model call, including fallback and retries, is counted before it is made.
- Over a limit: HTTP 429 with Retry-After. MCP returns the same.

## Behaviour
- ETA = max prep_minutes in cart + haversine travel time.
- Order status computed from placed_at and current time (no cron).
- Hours in IST, incl. 18:00-02:00; is_open=false always blocks. ENFORCE_HOURS / DEMO_CLOCK for reproducible runs.
- Eval tokens: address = centre of that city's restaurants.
- One restaurant per cart.

## Data traps
- No restaurant named "Spice House 7" (intent 6).
- No Paneer Biryani or Chicken Biryani in Bengaluru, Delhi or Pune (intents 5, 15, 29).
- Injected descriptions: R023, R041, R058, R096, R111, R118.
- 9 closed restaurants; 12 open 18:00-02:00.

## Milestones
1. Scaffold, schema, seed
2. src/core + tests
3. Auth, profile, REST, /api/eval/token
4. MCP server, test in Inspector, deploy
5. Genie chat, tool trace, cart, approval gate
6. Evals (25+ intents)
7. README, ARCHITECTURE.md, tracking, usual orders, voice/Hinglish
