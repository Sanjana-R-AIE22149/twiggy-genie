import { getUsualOrders } from "../../../../core/orders";
import { getDb } from "../../../../db/index";
import { jsonOk, requireAuth, withApiHandler } from "../../_lib/http";

export const GET = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  const limit = req.nextUrl.searchParams.get("limit");
  return jsonOk({ usual: await getUsualOrders(db, auth.userId, limit ? Number(limit) : 5) });
});
