import { z } from "zod";
import { addToCart } from "../../../../core/cart";
import { getDb } from "../../../../db/index";
import { jsonOk, parseJson, requireAuth, withApiHandler } from "../../_lib/http";

const addSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(50).default(1),
  extraAllergens: z.array(z.string()).optional(),
  replaceRestaurant: z.boolean().optional(),
});

export const POST = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  const body = await parseJson(req, addSchema);
  return jsonOk(await addToCart(db, auth.profile, body));
});
