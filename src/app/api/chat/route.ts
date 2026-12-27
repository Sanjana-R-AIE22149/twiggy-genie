import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getChatHistory, runGenieChat } from "../../../agent/genie";
import { extractBearerToken } from "../../../core/auth";
import { errorToResponseBody } from "../../../core/errors";
import { getDb } from "../../../db/index";
import { createTwiggyMcpServer } from "../../../mcp/server";
import { jsonOk, parseJson, requireAuth, withApiHandler } from "../_lib/http";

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
  const wantsStream =
    req.nextUrl.searchParams.get("stream") === "1" ||
    (req.headers.get("accept") ?? "").includes("text/event-stream");

  if (!wantsStream) {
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
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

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
          onEvent: (ev) => {
            send(ev.type, ev);
          },
        });
        send("done", result);
      } catch (err) {
        send("error", errorToResponseBody(err).body);
      } finally {
        await mcpServer.close().catch(() => {});
        controller.close();
      }
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
});
