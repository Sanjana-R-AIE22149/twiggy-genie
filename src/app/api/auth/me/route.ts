import { getDb } from "../../../../db/index";
import { jsonOk, requireAuth, withApiHandler } from "../../_lib/http";

export const GET = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  return jsonOk({
    userId: auth.userId,
    email: auth.email,
    isEval: auth.isEval,
    profile: auth.profile,
  });
});
