import { z } from "zod";
import { getChatHistory, runGenieChat } from "../../../agent/genie";
import { getDb } from "../../../db/index";
import { jsonOk, parseJson, requireAuth, withApiHandler } from "../_lib/http";
import { extractBearerToken } from "../../../core/auth";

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

  const origin = req.nextUrl.origin;
  const result = await runGenieChat({
    db,
    auth,
    token,
    message: body.message,
    mcpUrl: `${origin}/mcp`,
  });

  return jsonOk(result);
});
