import { z } from "zod";
import { signupUser } from "../../../../core/auth";
import { RULES } from "../../../../core/rate-limit";
import { getDb } from "../../../../db/index";
import { enforceRateLimit, getClientIp, jsonOk, parseJson, withApiHandler } from "../../_lib/http";

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6).max(128),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).default("veg"),
  allergens: z.array(z.string()).default([]),
  budget: z.number().int().positive().nullable().optional(),
  city: z.string().min(1),
  address: z.string().min(3).max(300),
  lat: z.number().optional(),
  lng: z.number().optional(),
});

export const POST = withApiHandler(async (req) => {
  const { db } = getDb();
  await enforceRateLimit(db, RULES.signup(getClientIp(req)));
  const body = await parseJson(req, signupSchema);
  const res = await signupUser(db, body);
  return jsonOk(res, 201);
});
