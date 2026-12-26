import { z } from "zod";
import { loginUser } from "../../../../core/auth";
import { RULES } from "../../../../core/rate-limit";
import { getDb } from "../../../../db/index";
import { enforceRateLimit, getClientIp, jsonOk, parseJson, withApiHandler } from "../../_lib/http";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const POST = withApiHandler(async (req) => {
  const { db } = getDb();
  const body = await parseJson(req, loginSchema);
  await enforceRateLimit(db, RULES.login(getClientIp(req), body.email));
  const res = await loginUser(db, body);
  return jsonOk(res);
});
