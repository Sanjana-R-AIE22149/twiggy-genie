import { z } from "zod";
import { updateProfile } from "../../../core/auth";
import { getDb } from "../../../db/index";
import { jsonOk, parseJson, requireAuth, withApiHandler } from "../_lib/http";

const updateSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().int().positive().nullable().optional(),
  city: z.string().min(1).optional(),
  address: z.string().min(3).max(300).optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
});

export const GET = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  return jsonOk(auth.profile);
});

export const PATCH = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  const body = await parseJson(req, updateSchema);
  const profile = await updateProfile(db, auth.userId, body);
  return jsonOk(profile);
});
