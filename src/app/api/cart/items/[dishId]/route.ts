import { type NextRequest } from "next/server";
import { z } from "zod";
import { removeFromCart, updateCartItem } from "../../../../../core/cart";
import { getDb } from "../../../../../db/index";
import { jsonError, jsonOk, parseJson, requireAuth } from "../../../_lib/http";

const patchSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

export async function PATCH(req: NextRequest, context: { params: Promise<{ dishId: string }> }) {
  try {
    const { dishId } = await context.params;
    const { db } = getDb();
    const auth = await requireAuth(req, db);
    const body = await parseJson(req, patchSchema);
    return jsonOk(await updateCartItem(db, auth.profile, { dishId, quantity: body.quantity }));
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(req: NextRequest, context: { params: Promise<{ dishId: string }> }) {
  try {
    const { dishId } = await context.params;
    const { db } = getDb();
    const auth = await requireAuth(req, db);
    return jsonOk(await removeFromCart(db, auth.profile, dishId));
  } catch (err) {
    return jsonError(err);
  }
}
