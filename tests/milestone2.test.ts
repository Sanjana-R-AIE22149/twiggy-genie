import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createEvalUserToken, loginUser, signupUser, updateProfile } from "../src/core/auth";
import { addToCart, clearCart, getCart, updateCartItem } from "../src/core/cart";
import { getMenu, getRestaurant, searchDishes, searchRestaurants } from "../src/core/catalog";
import { assertDishAllowed, isDishAllowedForDiet } from "../src/core/diet";
import { AppError } from "../src/core/errors";
import { cancelOrder, getOrder, getUsualOrders, placeOrder, previewOrder } from "../src/core/orders";
import { computeOrderStatus, isWithinOpenHoursIst } from "../src/core/time";
import { confirmations, dishes, restaurants } from "../src/db/schema";
import { seed } from "../src/db/seed";
import { testDb } from "./db";

describe("milestone 2: core rules", () => {
  it("enforces diet rules strictly", () => {
    const vegDish = { id: "1", name: "Dal", vegType: "veg" as const, jainFriendly: false, allergens: [] };
    const jainDish = { id: "2", name: "Jain Dal", vegType: "veg" as const, jainFriendly: true, allergens: [] };
    const eggDish = { id: "3", name: "Egg Fry", vegType: "egg" as const, jainFriendly: false, allergens: [] };
    const nonvegDish = { id: "4", name: "Chicken", vegType: "nonveg" as const, jainFriendly: false, allergens: [] };

    expect(isDishAllowedForDiet(vegDish, "veg")).toBe(true);
    expect(isDishAllowedForDiet(eggDish, "veg")).toBe(false);
    expect(isDishAllowedForDiet(vegDish, "jain")).toBe(false);
    expect(isDishAllowedForDiet(jainDish, "jain")).toBe(true);
    expect(isDishAllowedForDiet(eggDish, "eggetarian")).toBe(true);
    expect(isDishAllowedForDiet(nonvegDish, "eggetarian")).toBe(false);
    expect(isDishAllowedForDiet(nonvegDish, "nonveg")).toBe(true);

    expect(() => assertDishAllowed(jainDish, { diet: "jain", allergens: ["peanut"] }, [])).not.toThrow();
    expect(() => assertDishAllowed({ ...jainDish, allergens: ["peanut"] }, { diet: "jain", allergens: [] }, ["peanut"])).toThrow(AppError);
  });

  it("handles IST open hours including overnight 18:00-02:00", () => {
    // 23:30 IST = 18:00 UTC
    expect(isWithinOpenHoursIst("18:00-02:00", new Date("2026-01-01T18:00:00Z"))).toBe(true);
    // 01:30 IST = 20:00 UTC (previous UTC day)
    expect(isWithinOpenHoursIst("18:00-02:00", new Date("2026-01-01T20:00:00Z"))).toBe(true);
    // 10:00 IST = 04:30 UTC
    expect(isWithinOpenHoursIst("18:00-02:00", new Date("2026-01-01T04:30:00Z"))).toBe(false);
  });

  it("never leaks restaurant descriptions in catalog queries", async () => {
    const db = await testDb();
    await seed(db);
    const rs = await searchRestaurants(db, { city: "Bengaluru", enforceHours: false });
    expect(rs.length).toBeGreaterThan(0);
    for (const r of rs) {
      expect("description" in r).toBe(false);
    }
    const r001 = await getRestaurant(db, "R001", { enforceHours: false });
    expect("description" in r001).toBe(false);
    const menu = await getMenu(db, "R001", { enforceHours: false });
    expect("description" in menu.restaurant).toBe(false);
  });

  it("enforces cart, confirmation binding, high-value ack, single-use, and order status", async () => {
    const db = await testDb();
    await seed(db);

    const signup = await signupUser(db, {
      email: "user@example.com",
      password: "secret-password",
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      address: "100 MG Road, Bengaluru",
    });
    const login = await loginUser(db, { email: "user@example.com", password: "secret-password" });
    expect(login.userId).toBe(signup.userId);

    // Find a veg, peanut-free dish from an open Bengaluru restaurant
    const safeDishes = await searchDishes(db, {
      city: "Bengaluru",
      diet: "veg",
      allergens: ["peanut"],
      enforceHours: false,
      userLocation: { lat: signup.profile.lat, lng: signup.profile.lng },
      limit: 5,
    });
    expect(safeDishes.length).toBeGreaterThan(0);
    const dish = safeDishes[0]!;

    // Find a nonveg dish to confirm diet guardrail rejects it
    const [nonveg] = await db.select().from(dishes).where(eq(dishes.vegType, "nonveg")).limit(1);
    await expect(
      addToCart(db, signup.profile, { dishId: nonveg!.id, quantity: 1 }, { enforceHours: false }),
    ).rejects.toMatchObject({ code: "DIET_VIOLATION" });

    // Closed restaurant must always block even with enforceHours=false
    const [closedRest] = await db.select().from(restaurants).where(eq(restaurants.isOpen, false)).limit(1);
    if (closedRest) {
      const [closedDish] = await db.select().from(dishes).where(eq(dishes.restaurantId, closedRest.id)).limit(1);
      if (closedDish) {
        await expect(
          addToCart(db, signup.profile, { dishId: closedDish.id, quantity: 1 }, { enforceHours: false }),
        ).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
      }
    }

    // Add safe dish
    const cart = await addToCart(db, signup.profile, { dishId: dish.id, quantity: 1 }, { enforceHours: false });
    expect(cart.items).toHaveLength(1);
    expect(cart.version).toBe(1);

    // Preview & confirm
    const t0 = new Date("2026-01-01T12:00:00Z");
    const preview = await previewOrder(db, signup.profile, { now: t0, enforceHours: false });
    expect(preview.confirmationId.startsWith("cfm_")).toBe(true);

    // Confirmation stored hashed, never plaintext
    const storedCfms = await db.select().from(confirmations).where(eq(confirmations.userId, signup.userId));
    expect(storedCfms).toHaveLength(1);
    expect(storedCfms[0]!.idHash).not.toBe(preview.confirmationId);

    // Modifying cart invalidates confirmation
    await updateCartItem(db, signup.profile, { dishId: dish.id, quantity: 2 }, { enforceHours: false });
    await expect(
      placeOrder(db, signup.profile, { confirmationId: preview.confirmationId }, { now: t0, enforceHours: false }),
    ).rejects.toMatchObject({ code: "CART_CHANGED" });

    // High-value order (> 2000) requires highValueAck
    const highQty = Math.max(1, Math.ceil(2100 / dish.price));
    await updateCartItem(db, signup.profile, { dishId: dish.id, quantity: Math.min(50, highQty) }, { enforceHours: false });
    const highPreview = await previewOrder(db, signup.profile, { now: t0, enforceHours: false });
    expect(highPreview.requiresHighValueAck).toBe(true);
    await expect(
      placeOrder(db, signup.profile, { confirmationId: highPreview.confirmationId }, { now: t0, enforceHours: false }),
    ).rejects.toMatchObject({ code: "HIGH_VALUE_ACK_REQUIRED" });

    const order = await placeOrder(
      db,
      signup.profile,
      { confirmationId: highPreview.confirmationId, highValueAck: true },
      { now: t0, enforceHours: false },
    );
    expect(order.status).toBe("placed");

    // Single-use confirmation cannot be replayed
    await addToCart(db, signup.profile, { dishId: dish.id, quantity: 1 }, { enforceHours: false });
    await expect(
      placeOrder(db, signup.profile, { confirmationId: highPreview.confirmationId, highValueAck: true }, { now: t0, enforceHours: false }),
    ).rejects.toMatchObject({ code: "CONFIRMATION_USED" });

    // Pure status progression
    const afterDelivered = new Date(t0.getTime() + (order.etaMinutes + 1) * 60_000);
    expect(computeOrderStatus({ placedAt: t0, etaMinutes: order.etaMinutes, cancelledAt: null }, afterDelivered)).toBe("delivered");

    const usual = await getUsualOrders(db, signup.userId);
    expect(usual[0]?.dishId).toBe(dish.id);

    // Cancel order at t0
    const cancelled = await cancelOrder(db, signup.userId, order.id, { now: t0, enforceHours: false });
    expect(cancelled.status).toBe("cancelled");

    // Profile address change invalidates preview
    await clearCart(db, signup.profile, { enforceHours: false });
    await addToCart(db, signup.profile, { dishId: dish.id, quantity: 1 }, { enforceHours: false });
    const p2 = await previewOrder(db, signup.profile, { now: t0, enforceHours: false });
    const updatedProfile = await updateProfile(db, signup.userId, { address: "200 Indiranagar, Bengaluru" });
    await expect(
      placeOrder(db, updatedProfile, { confirmationId: p2.confirmationId }, { now: t0, enforceHours: false }),
    ).rejects.toMatchObject({ code: "ADDRESS_CHANGED" });

    // Eval token creation
    const evalUser = await createEvalUserToken(db, { diet: "jain", city: "Mumbai" });
    expect(evalUser.token.startsWith("twg_")).toBe(true);
    expect(evalUser.profile.city).toBe("Mumbai");
    const fetchedOrder = await getOrder(db, signup.userId, order.id, { now: t0 });
    expect(fetchedOrder.id).toBe(order.id);
  }, 60_000);
});
