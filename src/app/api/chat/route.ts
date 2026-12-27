import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { getChatHistory, runGenieChat } from "../../../agent/genie";
import { getDb } from "../../../db/index";
import { createTwiggyMcpServer } from "../../../mcp/server";
import { jsonOk, parseJson, requireAuth, withApiHandler } from "../_lib/http";
import { extractBearerToken } from "../../../core/auth";

export const maxDuration = 60;

const chatSchema = z.object({
  message: z.string().min(1).max(1000),
});

export const GET = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  const messages = await getChatHistory(db, auth.userId, 40);
  return jsonOk({ messages });
});

export const POST = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  const token = extractBearerToken(req.headers.get("authorization"))!;
  const body = await parseJson(req, chatSchema);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpServer = createTwiggyMcpServer(db, auth);
  await mcpServer.connect(serverTransport);

  try {
    const result = await runGenieChat({
      db,
      auth,
      token,
      message: body.message,
      mcpTransport: clientTransport,
    });

    return jsonOk(result);
  } finally {
    await mcpServer.close().catch(() => {});
  }
});
