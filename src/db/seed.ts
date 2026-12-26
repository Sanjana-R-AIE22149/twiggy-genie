import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getTableColumns, sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Db } from "./index";
import { dishes, restaurants } from "./schema";

const restaurantRow = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
  is_open: z.boolean(),
  price_band: z.number().int(),
});

const dishRow = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number(),
});

// Looks in data/ first, then the project root.
function load<T>(file: string, row: z.ZodType<T>): T[] {
  const path = [join("data", file), file].find((p) => existsSync(p));
  if (!path) throw new Error(`Dataset file not found: ${file}`);
  return z.array(row).parse(JSON.parse(readFileSync(path, "utf8")));
}

// On conflict, take every column from the new row, so seeding can be re-run.
function replaceAll(table: PgTable): Record<string, SQL> {
  return Object.fromEntries(
    Object.entries(getTableColumns(table)).map(([key, col]) => [key, sql.raw(`excluded."${col.name}"`)]),
  );
}

export async function seed(db: Db) {
  const rs = load("restaurants.json", restaurantRow).map((r) => ({
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
    lat: r.lat, lng: r.lng, rating: r.rating, openHours: r.open_hours,
    isOpen: r.is_open, priceBand: r.price_band,
  }));
  const ds = load("dishes.json", dishRow).map((d) => ({
    id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type,
    jainFriendly: d.jain_friendly, spiceLevel: d.spice_level, allergens: d.allergens,
    price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
  }));

  await db.insert(restaurants).values(rs)
    .onConflictDoUpdate({ target: restaurants.id, set: replaceAll(restaurants) });
  for (let i = 0; i < ds.length; i += 500) {
    await db.insert(dishes).values(ds.slice(i, i + 500))
      .onConflictDoUpdate({ target: dishes.id, set: replaceAll(dishes) });
  }
  return { restaurants: rs.length, dishes: ds.length };
}
