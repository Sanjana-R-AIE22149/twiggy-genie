import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/index";
import { cartItems, carts, confirmations, dishes, orderItems, orders, profiles, restaurants } from "../db/schema";
import { generateToken, hashToken, type UserProfile } from "./auth";
import { assertDishAllowed, type Diet } from "./diet";
import { AppError } from "./errors";
import { computeEtaMinutes, computeOrderStatus, getEffectiveNow, isRestaurantOpenNow, type ClockOptions, type OrderStatus } from "./time";

export const HIGH_VALUE_THRESHOLD = 2000;
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000; // 5 minutes

export interface OrderPreviewSnapshot {
  restaurantId: string;
  restaurantName: string;
  address: string;
  items: { dishId: string; name: string; price: number; quantity: number; lineTotal: number }[];
  subtotal: number;
  total: number;
  etaMinutes: number;
  requiresHighValueAck: boolean;
  budget: number | null;
  overBudget: boolean;
}

export interface OrderPreviewResult extends OrderPreviewSnapshot {
  confirmationId: string;
  cartVersion: number;
  expiresAt: string;
}

export interface OrderView {
  id: string;
  restaurantId: string;
  restaurantName: string;
  total: number;
  address: string;
  etaMinutes: number;
  status: OrderStatus;
  placedAt: string;
  cancelledAt: string | null;
  items: { dishId: string; name: string; price: number; quantity: number }[];
}

export async function previewOrder(
  db: Db,
  profile: UserProfile,
  opts: { extraAllergens?: string[]; extraDiet?: Diet } & ClockOptions = {},
): Promise<OrderPreviewResult> {
  const now = getEffectiveNow(opts.now);
  const [cart] = await db.select().from(carts).where(eq(carts.userId, profile.userId));
  if (!cart || !cart.restaurantId) {
    throw new AppError("CART_EMPTY", "Your cart is empty", 422);
  }

  const rows = await db
    .select({ item: cartItems, dish: dishes })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.userId, profile.userId));

  if (rows.length === 0) {
    throw new AppError("CART_EMPTY", "Your cart is empty", 422);
  }

  const [restaurant] = await db.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId));
  if (!restaurant) {
    throw new AppError("RESTAURANT_NOT_FOUND", `Restaurant "${cart.restaurantId}" not found`, 404);
  }
  if (!isRestaurantOpenNow(restaurant, { now: opts.now, enforceHours: opts.enforceHours })) {
    throw new AppError("RESTAURANT_CLOSED", `Restaurant "${restaurant.name}" is currently closed`, 422);
  }

  for (const { dish } of rows) {
    assertDishAllowed(dish, profile, opts.extraAllergens, opts.extraDiet);
  }

  const items = rows.map(({ item, dish }) => ({
    dishId: dish.id,
    name: dish.name,
    price: dish.price,
    quantity: item.quantity,
    lineTotal: dish.price * item.quantity,
  }));
  const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
  const maxPrep = Math.max(...rows.map(({ dish }) => dish.prepMinutes));
  const etaMinutes = computeEtaMinutes(maxPrep, { lat: restaurant.lat, lng: restaurant.lng }, { lat: profile.lat, lng: profile.lng });
  const requiresHighValueAck = subtotal > HIGH_VALUE_THRESHOLD;
  const overBudget = profile.budget !== null && subtotal > profile.budget;

  const snapshot: OrderPreviewSnapshot = {
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    address: profile.address,
    items,
    subtotal,
    total: subtotal,
    etaMinutes,
    requiresHighValueAck,
    budget: profile.budget,
    overBudget,
  };

  const { token: confirmationId, tokenHash: idHash } = generateToken("cfm");
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);

  await db.insert(confirmations).values({
    idHash,
    userId: profile.userId,
    cartVersion: cart.version,
    total: subtotal,
    snapshot,
    highValueAck: false,
    expiresAt,
    usedAt: null,
  });

  return {
    confirmationId,
    cartVersion: cart.version,
    expiresAt: expiresAt.toISOString(),
    ...snapshot,
  };
}

export async function placeOrder(
  db: Db,
  profile: UserProfile,
  input: { confirmationId: string; highValueAck?: boolean; overBudgetAck?: boolean; extraAllergens?: string[]; extraDiet?: Diet },
  clock: ClockOptions = {},
): Promise<OrderView> {
  if (!input.confirmationId?.trim()) {
    throw new AppError("CONFIRMATION_REQUIRED", "A confirmationId from preview_order is required to place an order", 400);
  }

  const now = getEffectiveNow(clock.now);
  const idHash = hashToken(input.confirmationId.trim());

  const placedOrderId = await db.transaction(async (tx) => {
    const [cfm] = await tx
      .select()
      .from(confirmations)
      .where(and(eq(confirmations.idHash, idHash), eq(confirmations.userId, profile.userId)));

    if (!cfm) {
      throw new AppError("INVALID_CONFIRMATION", "Confirmation ID not found or does not belong to you", 400);
    }
    if (cfm.usedAt) {
      throw new AppError("CONFIRMATION_USED", "This confirmation ID has already been used", 409);
    }
    if (cfm.expiresAt.getTime() <= now.getTime()) {
      throw new AppError("CONFIRMATION_EXPIRED", "This confirmation ID has expired. Please preview the order again.", 410);
    }

    const [currentProfile] = await tx.select().from(profiles).where(eq(profiles.userId, profile.userId));
    const snapshot = cfm.snapshot as OrderPreviewSnapshot;
    if (!currentProfile || currentProfile.address !== snapshot.address) {
      throw new AppError("ADDRESS_CHANGED", "Delivery address changed after preview. Please preview the order again.", 409);
    }

    const [cart] = await tx.select().from(carts).where(eq(carts.userId, profile.userId));
    if (!cart || !cart.restaurantId) {
      throw new AppError("CART_EMPTY", "Your cart is empty", 422);
    }
    if (cart.version !== cfm.cartVersion) {
      throw new AppError("CART_CHANGED", "Your cart changed after preview. Please preview the order again.", 409);
    }

    const rows = await tx
      .select({ item: cartItems, dish: dishes })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.userId, profile.userId));

    if (rows.length === 0) {
      throw new AppError("CART_EMPTY", "Your cart is empty", 422);
    }

    const [restaurant] = await tx.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId));
    if (!restaurant || !isRestaurantOpenNow(restaurant, { now: clock.now, enforceHours: clock.enforceHours })) {
      throw new AppError("RESTAURANT_CLOSED", "Restaurant is currently closed", 422);
    }

    for (const { dish } of rows) {
      assertDishAllowed(dish, currentProfile, input.extraAllergens, input.extraDiet);
    }

    const computedTotal = rows.reduce((sum, { item, dish }) => sum + dish.price * item.quantity, 0);
    if (computedTotal !== cfm.total) {
      throw new AppError("TOTAL_CHANGED", "Order total changed after preview. Please preview the order again.", 409);
    }

    if (computedTotal > HIGH_VALUE_THRESHOLD && !input.highValueAck) {
      throw new AppError(
        "HIGH_VALUE_ACK_REQUIRED",
        `Orders above Rs ${HIGH_VALUE_THRESHOLD} require explicit acknowledgement (highValueAck: true)`,
        422,
        { total: computedTotal, threshold: HIGH_VALUE_THRESHOLD },
      );
    }

    if (currentProfile.budget !== null && computedTotal > currentProfile.budget && !input.overBudgetAck) {
      throw new AppError(
        "OVER_BUDGET",
        `Order total Rs ${computedTotal} is above the budget of Rs ${currentProfile.budget}. Ask the user, then set overBudgetAck: true`,
        422,
        { total: computedTotal, budget: currentProfile.budget },
      );
    }

    // Atomic single-use consume inside the transaction.
    const [consumed] = await tx
      .update(confirmations)
      .set({ usedAt: now, highValueAck: Boolean(input.highValueAck) })
      .where(and(eq(confirmations.idHash, idHash), isNull(confirmations.usedAt), gt(confirmations.expiresAt, now)))
      .returning({ idHash: confirmations.idHash });

    if (!consumed) {
      throw new AppError("CONFIRMATION_USED", "This confirmation ID has already been used or expired", 409);
    }

    const maxPrep = Math.max(...rows.map(({ dish }) => dish.prepMinutes));
    const etaMinutes = computeEtaMinutes(maxPrep, { lat: restaurant.lat, lng: restaurant.lng }, { lat: currentProfile.lat, lng: currentProfile.lng });

    const [order] = await tx
      .insert(orders)
      .values({
        userId: profile.userId,
        restaurantId: restaurant.id,
        confirmationHash: idHash,
        total: computedTotal,
        address: currentProfile.address,
        etaMinutes,
        placedAt: now,
      })
      .returning({ id: orders.id });

    await tx.insert(orderItems).values(
      rows.map(({ item, dish }) => ({
        orderId: order!.id,
        dishId: dish.id,
        name: dish.name,
        price: dish.price,
        quantity: item.quantity,
      })),
    );

    await tx.delete(cartItems).where(eq(cartItems.userId, profile.userId));
    await tx
      .update(carts)
      .set({ restaurantId: null, version: sql`${carts.version} + 1` })
      .where(eq(carts.userId, profile.userId));

    return order!.id;
  });

  return getOrder(db, profile.userId, placedOrderId, clock);
}

export async function getOrder(
  db: Db,
  userId: string,
  orderId: string,
  clock: ClockOptions = {},
): Promise<OrderView> {
  const [row] = await db
    .select({ order: orders, restaurantName: restaurants.name })
    .from(orders)
    .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)));

  if (!row) {
    throw new AppError("ORDER_NOT_FOUND", `Order "${orderId}" not found`, 404);
  }

  const items = await db
    .select({
      dishId: orderItems.dishId,
      name: orderItems.name,
      price: orderItems.price,
      quantity: orderItems.quantity,
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));

  const now = getEffectiveNow(clock.now);
  return {
    id: row.order.id,
    restaurantId: row.order.restaurantId,
    restaurantName: row.restaurantName,
    total: row.order.total,
    address: row.order.address,
    etaMinutes: row.order.etaMinutes,
    status: computeOrderStatus(row.order, now),
    placedAt: row.order.placedAt.toISOString(),
    cancelledAt: row.order.cancelledAt ? row.order.cancelledAt.toISOString() : null,
    items,
  };
}

export async function listOrders(
  db: Db,
  userId: string,
  limit = 20,
  clock: ClockOptions = {},
): Promise<OrderView[]> {
  const rows = await db
    .select({ order: orders, restaurantName: restaurants.name })
    .from(orders)
    .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt))
    .limit(Math.min(Math.max(limit, 1), 50));

  const now = getEffectiveNow(clock.now);
  const views: OrderView[] = [];
  for (const row of rows) {
    const items = await db
      .select({
        dishId: orderItems.dishId,
        name: orderItems.name,
        price: orderItems.price,
        quantity: orderItems.quantity,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, row.order.id));
    views.push({
      id: row.order.id,
      restaurantId: row.order.restaurantId,
      restaurantName: row.restaurantName,
      total: row.order.total,
      address: row.order.address,
      etaMinutes: row.order.etaMinutes,
      status: computeOrderStatus(row.order, now),
      placedAt: row.order.placedAt.toISOString(),
      cancelledAt: row.order.cancelledAt ? row.order.cancelledAt.toISOString() : null,
      items,
    });
  }
  return views;
}

export async function cancelOrder(
  db: Db,
  userId: string,
  orderId: string,
  clock: ClockOptions = {},
): Promise<OrderView> {
  const now = getEffectiveNow(clock.now);
  const current = await getOrder(db, userId, orderId, { now, enforceHours: clock.enforceHours });
  if (current.status === "cancelled") return current;
  if (current.status === "out_for_delivery" || current.status === "delivered") {
    throw new AppError("CANNOT_CANCEL", `Cannot cancel an order with status "${current.status}"`, 409);
  }
  await db
    .update(orders)
    .set({ cancelledAt: now })
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId), isNull(orders.cancelledAt)));
  return getOrder(db, userId, orderId, { now, enforceHours: clock.enforceHours });
}

export async function getUsualOrders(
  db: Db,
  userId: string,
  limit = 5,
): Promise<{ dishId: string; name: string; restaurantId: string; restaurantName: string; price: number; orderCount: number }[]> {
  const rows = await db
    .select({
      dishId: orderItems.dishId,
      name: orderItems.name,
      restaurantId: orders.restaurantId,
      restaurantName: restaurants.name,
      price: orderItems.price,
      orderCount: sql<number>`count(*)::int`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orderItems.orderId, orders.id))
    .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(and(eq(orders.userId, userId), isNull(orders.cancelledAt)))
    .groupBy(orderItems.dishId, orderItems.name, orders.restaurantId, restaurants.name, orderItems.price)
    .orderBy(desc(sql`count(*)`))
    .limit(Math.min(Math.max(limit, 1), 10));

  return rows;
}
