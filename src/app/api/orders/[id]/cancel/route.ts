import { type NextRequest } from "next/server";
import { cancelOrder } from "../../../../../core/orders";
import { getDb } from "../../../../../db/index";
import { jsonError, jsonOk, requireAuth } from "../../../_lib/http";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { db } = getDb();
    const auth = await requireAuth(req, db);
    return jsonOk(await cancelOrder(db, auth.userId, id));
  } catch (err) {
    return jsonError(err);
  }
}
