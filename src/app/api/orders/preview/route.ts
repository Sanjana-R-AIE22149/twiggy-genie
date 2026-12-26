import { z } from "zod";
import { previewOrder } from "../../../../core/orders";
import { getDb } from "../../../../db/index";
import { jsonOk, parseJson, requireAuth, withApiHandler } from "../../_lib/http";

const previewSchema = z.object({
  extraAllergens: z.array(z.string()).optional(),
});

export const POST = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  const body = req.headers.get("content-length") && req.headers.get("content-length") !== "0"
    ? await parseJson(req, previewSchema)
    : {};
  return jsonOk(await previewOrder(db, auth.profile, body));
});
