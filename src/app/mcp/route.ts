import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { NextResponse, type NextRequest } from "next/server";
import { RULES } from "../../core/rate-limit";
import { getDb } from "../../db/index";
import { createTwiggyMcpServer } from "../../mcp/server";
import { enforceRateLimit, jsonError, requireAuth } from "../api/_lib/http";

async function handleMcp(req: NextRequest): Promise<Response> {
  try {
    const { db } = getDb();
    const auth = await requireAuth(req, db);
    await enforceRateLimit(db, RULES.mcp(auth.userId));

    const server = createTwiggyMcpServer(db, auth);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    await server.connect(transport);
    try {
      return await transport.handleRequest(req);
    } finally {
      await server.close().catch(() => {});
    }
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: NextRequest) {
  return handleMcp(req);
}

export async function GET(req: NextRequest) {
  return handleMcp(req);
}

export async function DELETE() {
  return NextResponse.json({ error: { code: "METHOD_NOT_ALLOWED", message: "Stateless MCP endpoint" } }, { status: 405 });
}
