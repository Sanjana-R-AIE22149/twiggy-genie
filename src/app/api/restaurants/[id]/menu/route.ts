import { type NextRequest } from "next/server";
import { authenticateToken, extractBearerToken } from "../../../../../core/auth";
import { getMenu } from "../../../../../core/catalog";
import type { Diet } from "../../../../../core/diet";
import { getDb } from "../../../../../db/index";
import { jsonError, jsonOk } from "../../../_lib/http";

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { db } = getDb();
    const sp = req.nextUrl.searchParams;
    const token = extractBearerToken(req.headers.get("authorization"));
    const auth = token ? await authenticateToken(db, token).catch(() => null) : null;

    const dietParam = sp.get("diet") as Diet | null;
    const menu = await getMenu(db, id, {
      diet: dietParam ?? auth?.profile.diet,
      allergens: auth?.profile.allergens ?? [],
      maxPrice: sp.get("maxPrice") ? Number(sp.get("maxPrice")) : undefined,
      minSpice: sp.get("minSpice") ? Number(sp.get("minSpice")) : undefined,
      maxSpice: sp.get("maxSpice") ? Number(sp.get("maxSpice")) : undefined,
      query: sp.get("q") ?? sp.get("query") ?? undefined,
      userLocation: auth ? { lat: auth.profile.lat, lng: auth.profile.lng } : undefined,
    });
    return jsonOk(menu);
  } catch (err) {
    return jsonError(err);
  }
}
