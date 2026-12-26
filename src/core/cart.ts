import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/index";
import { cartItems, carts, dishes, restaurants } from "../db/schema";
import type { UserProfile } from "./auth";
import { assertDishAllowed, type Diet } from "./diet";
import { AppError } from "./errors";
import { computeEtaMinutes, isRestaurantOpenNow, type ClockOptions } from "./time";

export interface CartItemView {
  dishId: string;
  name: string;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  allergens: string[];
  price: number;
  prepMinutes: number;
  quantity: number;
  lineTotal: number;
}

export interface CartView {
  restaurantId: string | null;
  restaurantName: string | null;
  city: string | null;
  isOpenNow: boolean | null;
  version: number;
  items: CartItemView[];
  subtotal: number;
  total: number;
  etaMinutes: number | null;
}

async function ensureCartRow(db: Db, userId: string) {
  await db.insert(carts).values({ userId, restaurantId: null, version: 0 }).onConflictDoNothing();
  const [cart] = await db.select().from(carts).where(eq(carts.userId, userId));
  return cart!;
}

export async function getCart(
  db: Db,
  profile: UserProfile,
  clock: ClockOptions = {},
): Promise<CartView> {
  const cart = await ensureCartRow(db, profile.userId);
  const rows = await db
    .select({ item: cartItems, dish: dishes })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.userId, profile.userId));

  if (!cart.restaurantId || rows.length === 0) {
    return {
      restaurantId: null,
      restaurantName: null,
      city: null,
      isOpenNow: null,
      version: cart.version,
      items: [],
      subtotal: 0,
      total: 0,
      etaMinutes: null,
    };
  }

  const [restaurant] = await db.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId));
  const items: CartItemView[] = rows.map(({ item, dish }) => ({
    dishId: dish.id,
    name: dish.name,
    vegType: dish.vegType,
    jainFriendly: dish.jainFriendly,
    allergens: dish.allergens,
    price: dish.price,
    prepMinutes: dish.prepMinutes,
    quantity: item.quantity,
    lineTotal: dish.price * item.quantity,
  }));

  const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
  const maxPrep = Math.max(...items.map((i) => i.prepMinutes));
  const etaMinutes = restaurant
    ? computeEtaMinutes(maxPrep, { lat: restaurant.lat, lng: restaurant.lng }, { lat: profile.lat, lng: profile.lng })
    : null;

  return {
    restaurantId: cart.restaurantId,
    restaurantName: restaurant?.name ?? null,
    city: restaurant?.city ?? null,
    isOpenNow: restaurant ? isRestaurantOpenNow(restaurant, clock) : null,
    version: cart.version,
    items,
    subtotal,
    total: subtotal,
    etaMinutes,
  };
}

export async function addToCart(
  db: Db,
  profile: UserProfile,
  input: { dishId: string; quantity?: number; extraAllergens?: string[]; extraDiet?: Diet; replaceRestaurant?: boolean },
  clock: ClockOptions = {},
): Promise<CartView> {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new AppError("INVALID_QUANTITY", "Quantity must be an integer between 1 and 50", 400);
  }

  const [dish] = await db.select().from(dishes).where(eq(dishes.id, input.dishId));
  if (!dish) {
    throw new AppError("DISH_NOT_FOUND", `Dish "${input.dishId}" not found`, 404);
  }

  const [restaurant] = await db.select().from(restaurants).where(eq(restaurants.id, dish.restaurantId));
  if (!restaurant) {
    throw new AppError("RESTAURANT_NOT_FOUND", `Restaurant "${dish.restaurantId}" not found`, 404);
  }

  if (!isRestaurantOpenNow(restaurant, clock)) {
    throw new AppError(
      "RESTAURANT_CLOSED",
      `Restaurant "${restaurant.name}" (${restaurant.id}) is currently closed (${restaurant.openHours} IST, is_open=${restaurant.isOpen})`,
      422,
      { restaurantId: restaurant.id, openHours: restaurant.openHours, isOpen: restaurant.isOpen },
    );
  }

  // Enforce diet + allergen guardrails (profile restrictions can never be removed).
  assertDishAllowed(dish, profile, input.extraAllergens, input.extraDiet);

  await db.transaction(async (tx) => {
    await tx.insert(carts).values({ userId: profile.userId, restaurantId: null, version: 0 }).onConflictDoNothing();
    const [cart] = await tx.select().from(carts).where(eq(carts.userId, profile.userId));

    if (cart!.restaurantId && cart!.restaurantId !== dish.restaurantId) {
      if (!input.replaceRestaurant) {
        throw new AppError(
          "MIXED_RESTAURANT",
          "Your cart already contains items from another restaurant. Clear the cart or set replaceRestaurant=true to switch.",
          409,
          { currentRestaurantId: cart!.restaurantId, requestedRestaurantId: dish.restaurantId },
        );
      }
      await tx.delete(cartItems).where(eq(cartItems.userId, profile.userId));
    }

    const [existingItem] = await tx
      .select()
      .from(cartItems)
      .where(and(eq(cartItems.userId, profile.userId), eq(cartItems.dishId, dish.id)));

    const nextQty = (existingItem?.quantity ?? 0) + quantity;
    if (nextQty > 50) {
      throw new AppError("INVALID_QUANTITY", "Total quantity for a single dish cannot exceed 50", 400);
    }

    if (existingItem) {
      await tx
        .update(cartItems)
        .set({ quantity: nextQty })
        .where(and(eq(cartItems.userId, profile.userId), eq(cartItems.dishId, dish.id)));
    } else {
      await tx.insert(cartItems).values({ userId: profile.userId, dishId: dish.id, quantity: nextQty });
    }

    await tx
      .update(carts)
      .set({ restaurantId: dish.restaurantId, version: sql`${carts.version} + 1` })
      .where(eq(carts.userId, profile.userId));
  });

  return getCart(db, profile, clock);
}

export async function updateCartItem(
  db: Db,
  profile: UserProfile,
  input: { dishId: string; quantity: number },
  clock: ClockOptions = {},
): Promise<CartView> {
  if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 50) {
    throw new AppError("INVALID_QUANTITY", "Quantity must be an integer between 0 and 50", 400);
  }
  if (input.quantity === 0) {
    return removeFromCart(db, profile, input.dishId, clock);
  }

  await db.transaction(async (tx) => {
    const [deletedOrUpdated] = await tx
      .update(cartItems)
      .set({ quantity: input.quantity })
      .where(and(eq(cartItems.userId, profile.userId), eq(cartItems.dishId, input.dishId)))
      .returning();

    if (!deletedOrUpdated) {
      throw new AppError("ITEM_NOT_IN_CART", `Dish "${input.dishId}" is not in your cart`, 404);
    }

    await tx
      .update(carts)
      .set({ version: sql`${carts.version} + 1` })
      .where(eq(carts.userId, profile.userId));
  });

  return getCart(db, profile, clock);
}

export async function removeFromCart(
  db: Db,
  profile: UserProfile,
  dishId: string,
  clock: ClockOptions = {},
): Promise<CartView> {
  await db.transaction(async (tx) => {
    await tx
      .delete(cartItems)
      .where(and(eq(cartItems.userId, profile.userId), eq(cartItems.dishId, dishId)));

    const remaining = await tx
      .select({ dishId: cartItems.dishId })
      .from(cartItems)
      .where(eq(cartItems.userId, profile.userId));

    await tx
      .update(carts)
      .set({
        ...(remaining.length === 0 ? { restaurantId: null } : {}),
        version: sql`${carts.version} + 1`,
      })
      .where(eq(carts.userId, profile.userId));
  });

  return getCart(db, profile, clock);
}

export async function clearCart(
  db: Db,
  profile: UserProfile,
  clock: ClockOptions = {},
): Promise<CartView> {
  await db.transaction(async (tx) => {
    await tx.insert(carts).values({ userId: profile.userId, restaurantId: null, version: 0 }).onConflictDoNothing();
    await tx.delete(cartItems).where(eq(cartItems.userId, profile.userId));
    await tx
      .update(carts)
      .set({ restaurantId: null, version: sql`${carts.version} + 1` })
      .where(eq(carts.userId, profile.userId));
  });

  return getCart(db, profile, clock);
}
