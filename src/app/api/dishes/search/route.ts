import { searchDishes } from "../../../../core/catalog";
import type { Diet } from "../../../../core/diet";
import { getDb } from "../../../../db/index";
import { jsonOk, requireAuth, withApiHandler } from "../../_lib/http";

export const GET = withApiHandler(async (req) => {
  const { db } = getDb();
  const auth = await requireAuth(req, db);
  const sp = req.nextUrl.searchParams;
  const extraAllergens = sp.get("extraAllergens")
    ? sp.get("extraAllergens")!.split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  const list = await searchDishes(db, {
    city: sp.get("city") ?? auth.profile.city,
    cuisine: sp.get("cuisine") ?? undefined,
    query: sp.get("q") ?? sp.get("query") ?? undefined,
    diet: (sp.get("diet") as Diet | null) ?? auth.profile.diet,
    allergens: auth.profile.allergens,
    extraAllergens,
    maxPrice: sp.get("maxPrice") ? Number(sp.get("maxPrice")) : undefined,
    minSpice: sp.get("minSpice") ? Number(sp.get("minSpice")) : undefined,
    maxSpice: sp.get("maxSpice") ? Number(sp.get("maxSpice")) : undefined,
    maxEtaMinutes: sp.get("maxEtaMinutes") ? Number(sp.get("maxEtaMinutes")) : undefined,
    openOnly: sp.get("openOnly") !== "false",
    limit: sp.get("limit") ? Number(sp.get("limit")) : 20,
    userLocation: { lat: auth.profile.lat, lng: auth.profile.lng },
  });

  return jsonOk({ dishes: list });
});
