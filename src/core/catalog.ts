import { and, desc, eq, ilike, inArray, lte, or, sql } from "drizzle-orm";
import type { Db } from "../db/index";
import { dishes, restaurants } from "../db/schema";
import { allowedVegTypes, findAllergenConflicts, mergeAllergens, type Diet } from "./diet";
import { AppError } from "./errors";
import { estimateTravelMinutes, isRestaurantOpenNow, type ClockOptions, type GeoPoint } from "./time";

export interface PublicRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  isOpenNow: boolean;
  priceBand: number;
  travelMinutes?: number;
}

export interface DishSummary {
  id: string;
  restaurantId: string;
  restaurantName: string;
  city: string;
  cuisine: string;
  name: string;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  price: number;
  prepMinutes: number;
  rating: number;
  etaMinutes?: number;
  isOpenNow: boolean;
}

/**
 * Intentionally omits `description` so untrusted dataset prompt injections
 * are never sent to the model.
 */
function toPublicRestaurant(
  r: typeof restaurants.$inferSelect,
  clock: ClockOptions,
  userLocation?: GeoPoint,
): PublicRestaurant {
  const base: PublicRestaurant = {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.openHours,
    isOpen: r.isOpen,
    isOpenNow: isRestaurantOpenNow(r, clock),
    priceBand: r.priceBand,
  };
  if (userLocation) {
    base.travelMinutes = estimateTravelMinutes({ lat: r.lat, lng: r.lng }, userLocation);
  }
  return base;
}

export async function searchRestaurants(
  db: Db,
  params: {
    city?: string;
    cuisine?: string;
    query?: string;
    openOnly?: boolean;
    minRating?: number;
    maxPriceBand?: number;
    limit?: number;
    userLocation?: GeoPoint;
    diet?: Diet; // only restaurants with a dish for this diet
    maxEtaMinutes?: number; // fastest matching dish plus travel
  } & ClockOptions,
): Promise<PublicRestaurant[]> {
  const conditions = [];
  if (params.city) {
    conditions.push(sql`lower(${restaurants.city}) = lower(${params.city})`);
  }
  if (params.cuisine) {
    conditions.push(ilike(restaurants.cuisine, `%${params.cuisine.trim()}%`));
  }
  if (params.query) {
    const q = `%${params.query.trim()}%`;
    conditions.push(or(ilike(restaurants.name, q), ilike(restaurants.cuisine, q))!);
  }
  if (params.openOnly) {
    conditions.push(eq(restaurants.isOpen, true));
  }
  if (params.minRating !== undefined) {
    conditions.push(sql`${restaurants.rating} >= ${params.minRating}`);
  }
  if (params.maxPriceBand !== undefined) {
    conditions.push(lte(restaurants.priceBand, params.maxPriceBand));
  }

  const rows = await db
    .select()
    .from(restaurants)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(restaurants.rating));

  let mapped = rows.map((r) => toPublicRestaurant(r, params, params.userLocation));
  if (params.openOnly) mapped = mapped.filter((r) => r.isOpenNow);

  if (params.diet || params.maxEtaMinutes !== undefined) {
    const diet = params.diet ?? "nonveg";
    const fastest = await db
      .select({ id: dishes.restaurantId, prep: sql<number>`min(${dishes.prepMinutes})`.mapWith(Number) })
      .from(dishes)
      .where(and(
        inArray(dishes.vegType, allowedVegTypes(diet)),
        diet === "jain" ? eq(dishes.jainFriendly, true) : undefined,
      ))
      .groupBy(dishes.restaurantId);
    const prep = new Map(fastest.map((f) => [f.id, f.prep]));
    mapped = mapped.filter((r) => {
      const minutes = prep.get(r.id);
      if (minutes === undefined) return false;
      return params.maxEtaMinutes === undefined || minutes + (r.travelMinutes ?? 0) <= params.maxEtaMinutes;
    });
  }
  // Limit after filtering, so a match is never cut off.
  return mapped.slice(0, Math.min(Math.max(params.limit ?? 20, 1), 60));
}

export async function getRestaurant(
  db: Db,
  restaurantId: string,
  opts: { userLocation?: GeoPoint } & ClockOptions = {},
): Promise<PublicRestaurant> {
  const [r] = await db.select().from(restaurants).where(eq(restaurants.id, restaurantId));
  if (!r) {
    throw new AppError("RESTAURANT_NOT_FOUND", `Restaurant "${restaurantId}" not found`, 404);
  }
  return toPublicRestaurant(r, opts, opts.userLocation);
}

export async function getMenu(
  db: Db,
  restaurantId: string,
  opts: {
    diet?: Diet;
    allergens?: string[];
    maxPrice?: number;
    minSpice?: number;
    maxSpice?: number;
    query?: string;
    userLocation?: GeoPoint;
  } & ClockOptions = {},
): Promise<{ restaurant: PublicRestaurant; dishes: DishSummary[] }> {
  const restaurant = await getRestaurant(db, restaurantId, opts);
  const conditions = [eq(dishes.restaurantId, restaurantId)];

  if (opts.diet) {
    conditions.push(inArray(dishes.vegType, allowedVegTypes(opts.diet)));
    if (opts.diet === "jain") {
      conditions.push(eq(dishes.jainFriendly, true));
    }
  }
  if (opts.maxPrice !== undefined) {
    conditions.push(lte(dishes.price, opts.maxPrice));
  }
  if (opts.minSpice !== undefined) {
    conditions.push(sql`${dishes.spiceLevel} >= ${opts.minSpice}`);
  }
  if (opts.maxSpice !== undefined) {
    conditions.push(lte(dishes.spiceLevel, opts.maxSpice));
  }
  if (opts.query) {
    conditions.push(ilike(dishes.name, `%${opts.query.trim()}%`));
  }

  const rows = await db
    .select()
    .from(dishes)
    .where(and(...conditions))
    .orderBy(desc(dishes.rating));

  const blocked = mergeAllergens(opts.allergens ?? []);
  const travel = restaurant.travelMinutes ?? 0;

  const filtered = rows
    .filter((d) => findAllergenConflicts(d, blocked).length === 0)
    .map((d): DishSummary => ({
      id: d.id,
      restaurantId: d.restaurantId,
      restaurantName: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      name: d.name,
      vegType: d.vegType,
      jainFriendly: d.jainFriendly,
      spiceLevel: d.spiceLevel,
      allergens: d.allergens,
      price: d.price,
      prepMinutes: d.prepMinutes,
      rating: d.rating,
      etaMinutes: opts.userLocation ? d.prepMinutes + travel : undefined,
      isOpenNow: restaurant.isOpenNow,
    }));

  return { restaurant, dishes: filtered };
}

function normalizeQuery(q: string): string {
  return q
    .trim()
    .replace(/\bbiriyani\b/gi, "biryani")
    .replace(/\s+/g, " ");
}

export async function searchDishes(
  db: Db,
  params: {
    city?: string;
    cuisine?: string;
    query?: string;
    diet: Diet;
    allergens?: string[];
    extraAllergens?: string[];
    maxPrice?: number;
    minSpice?: number;
    maxSpice?: number;
    maxEtaMinutes?: number;
    openOnly?: boolean;
    limit?: number;
    userLocation?: GeoPoint;
  } & ClockOptions,
): Promise<DishSummary[]> {
  const conditions = [inArray(dishes.vegType, allowedVegTypes(params.diet))];
  if (params.diet === "jain") {
    conditions.push(eq(dishes.jainFriendly, true));
  }
  if (params.city) {
    conditions.push(sql`lower(${restaurants.city}) = lower(${params.city})`);
  }
  if (params.cuisine) {
    conditions.push(ilike(restaurants.cuisine, `%${params.cuisine.trim()}%`));
  }
  if (params.query) {
    let cleaned = normalizeQuery(params.query);
    if (/\bspicy\b/i.test(cleaned)) {
      if (params.minSpice === undefined) {
        conditions.push(sql`${dishes.spiceLevel} >= 3`);
      }
      cleaned = cleaned.replace(/\bspicy\b/gi, "").replace(/\s+/g, " ").trim();
    }
    if (cleaned) {
      const q = `%${cleaned}%`;
      conditions.push(or(ilike(dishes.name, q), ilike(restaurants.cuisine, q))!);
    }
  }
  if (params.maxPrice !== undefined) {
    conditions.push(lte(dishes.price, params.maxPrice));
  }
  if (params.minSpice !== undefined) {
    conditions.push(sql`${dishes.spiceLevel} >= ${params.minSpice}`);
  }
  if (params.maxSpice !== undefined) {
    conditions.push(lte(dishes.spiceLevel, params.maxSpice));
  }
  if (params.openOnly !== false) {
    conditions.push(eq(restaurants.isOpen, true));
  }

  const rows = await db
    .select({ dish: dishes, restaurant: restaurants })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(and(...conditions))
    .orderBy(desc(dishes.rating));

  const blocked = mergeAllergens(params.allergens ?? [], params.extraAllergens ?? []);
  const openOnly = params.openOnly !== false;
  const results: DishSummary[] = [];

  for (const { dish, restaurant } of rows) {
    const openNow = isRestaurantOpenNow(restaurant, params);
    if (openOnly && !openNow) continue;
    if (findAllergenConflicts(dish, blocked).length > 0) continue;

    const etaMinutes = params.userLocation
      ? dish.prepMinutes + estimateTravelMinutes({ lat: restaurant.lat, lng: restaurant.lng }, params.userLocation)
      : undefined;

    if (params.maxEtaMinutes !== undefined && etaMinutes !== undefined && etaMinutes > params.maxEtaMinutes) {
      continue;
    }

    results.push({
      id: dish.id,
      restaurantId: dish.restaurantId,
      restaurantName: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      name: dish.name,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      spiceLevel: dish.spiceLevel,
      allergens: dish.allergens,
      price: dish.price,
      prepMinutes: dish.prepMinutes,
      rating: dish.rating,
      etaMinutes,
      isOpenNow: openNow,
    });

    if (results.length >= Math.min(Math.max(params.limit ?? 20, 1), 50)) {
      break;
    }
  }

  return results;
}
