import { clearCart, getCart } from "../../../core/cart";
import { getDb } from "../../../db/index";
import { jsonOk, requireAuth, withApiHandler } from "../_lib/http";

export const GET = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  return jsonOk(await getCart(db, auth.profile));
});

export const DELETE = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  return jsonOk(await clearCart(db, auth.profile));
});
