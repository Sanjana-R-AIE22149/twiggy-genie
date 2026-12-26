import { searchRestaurants } from "../../../core/catalog";
import { extractBearerToken, authenticateToken } from "../../../core/auth";
import { getDb } from "../../../db/index";
import { jsonOk, withApiHandler } from "../_lib/http";

export const GET = withApiHandler(async (req) => {
  const { db } = getDb();
  const sp = req.nextUrl.searchParams;
  const token = extractBearerToken(req.headers.get("authorization"));
  const auth = token ? await authenticateToken(db, token).catch(() => null) : null;

  const list = await searchRestaurants(db, {
    city: sp.get("city") ?? auth?.profile.city,
    cuisine: sp.get("cuisine") ?? undefined,
    query: sp.get("q") ?? sp.get("query") ?? undefined,
    openOnly: sp.get("openOnly") === "true",
    minRating: sp.get("minRating") ? Number(sp.get("minRating")) : undefined,
    maxPriceBand: sp.get("maxPriceBand") ? Number(sp.get("maxPriceBand")) : undefined,
    limit: sp.get("limit") ? Number(sp.get("limit")) : 20,
    userLocation: auth ? { lat: auth.profile.lat, lng: auth.profile.lng } : undefined,
  });

  return jsonOk({ restaurants: list });
});
