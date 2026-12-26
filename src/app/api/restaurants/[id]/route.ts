import { type NextRequest } from "next/server";
import { authenticateToken, extractBearerToken } from "../../../../core/auth";
import { getRestaurant } from "../../../../core/catalog";
import { getDb } from "../../../../db/index";
import { jsonError, jsonOk } from "../../_lib/http";

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const { db } = getDb();
    const token = extractBearerToken(req.headers.get("authorization"));
    const auth = token ? await authenticateToken(db, token).catch(() => null) : null;
    const restaurant = await getRestaurant(db, id, {
      userLocation: auth ? { lat: auth.profile.lat, lng: auth.profile.lng } : undefined,
    });
    return jsonOk(restaurant);
  } catch (err) {
    return jsonError(err);
  }
}
