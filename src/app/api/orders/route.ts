import { z } from "zod";
import { listOrders, placeOrder } from "../../../core/orders";
import { getDb } from "../../../db/index";
import { jsonOk, parseJson, requireAuth, withApiHandler } from "../_lib/http";

const placeSchema = z.object({
  confirmationId: z.string().min(1),
  highValueAck: z.boolean().optional(),
  overBudgetAck: z.boolean().optional(),
  extraAllergens: z.array(z.string()).optional(),
});

export const GET = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  const limit = req.nextUrl.searchParams.get("limit");
  return jsonOk({ orders: await listOrders(db, auth.userId, limit ? Number(limit) : 20) });
});

export const POST = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  const body = await parseJson(req, placeSchema);
  return jsonOk(await placeOrder(db, auth.profile, body), 201);
});
