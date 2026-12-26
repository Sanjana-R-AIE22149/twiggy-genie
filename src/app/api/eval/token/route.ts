import { z } from "zod";
import { createEvalUserToken } from "../../../../core/auth";
import { RULES } from "../../../../core/rate-limit";
import { getDb } from "../../../../db/index";
import { enforceRateLimit, getClientIp, jsonOk, parseJson, withApiHandler } from "../../_lib/http";

const evalSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).default("veg"),
  allergens: z.array(z.string()).default([]),
  budget: z.number().int().positive().nullable().optional(),
  city: z.string().min(1).default("Bengaluru"),
  address: z.string().min(1).max(300).optional(),
});

export const POST = withApiHandler(async (req) => {
  const { db } = getDb();
  await enforceRateLimit(db, RULES.evalToken(getClientIp(req)));
  const body = await parseJson(req, evalSchema);
  const res = await createEvalUserToken(db, body);
  return jsonOk(res, 201);
});
