import { z } from "zod";

const int = z.number().int();
const status = z.enum(["placed", "accepted", "preparing", "out_for_delivery", "delivered", "cancelled"]);
const vegType = z.enum(["veg", "egg", "nonveg"]);
const line = { dishId: z.string(), name: z.string(), price: int, quantity: int };

const restaurant = z.object({
  id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(),
  lat: z.number(), lng: z.number(), rating: z.number(), openHours: z.string(),
  isOpen: z.boolean(), isOpenNow: z.boolean(), priceBand: int, travelMinutes: int.optional(),
});

const dish = z.object({
  id: z.string(), restaurantId: z.string(), restaurantName: z.string(), city: z.string(), cuisine: z.string(),
  name: z.string(), vegType, jainFriendly: z.boolean(), spiceLevel: int, allergens: z.array(z.string()),
  price: int, prepMinutes: int, rating: z.number(), etaMinutes: int.optional(), isOpenNow: z.boolean(),
});

const order = z.object({
  id: z.string(), restaurantId: z.string(), restaurantName: z.string(), total: int, address: z.string(),
  etaMinutes: int, status, placedAt: z.string(), cancelledAt: z.string().nullable(), items: z.array(z.object(line)),
});

export const outputs = {
  profile: {
    userId: z.string(), diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]), allergens: z.array(z.string()),
    budget: int.nullable(), city: z.string(), address: z.string(), lat: z.number(), lng: z.number(),
  },
  restaurants: { restaurants: z.array(restaurant) },
  menu: { restaurant, dishes: z.array(dish) },
  dishes: { dishes: z.array(dish) },
  cart: {
    restaurantId: z.string().nullable(), restaurantName: z.string().nullable(), city: z.string().nullable(),
    isOpenNow: z.boolean().nullable(), version: int,
    items: z.array(z.object({
      ...line, vegType, jainFriendly: z.boolean(), allergens: z.array(z.string()), prepMinutes: int, lineTotal: int,
    })),
    subtotal: int, total: int, etaMinutes: int.nullable(),
  },
  preview: {
    confirmationId: z.string(), cartVersion: int, expiresAt: z.string(),
    restaurantId: z.string(), restaurantName: z.string(), address: z.string(),
    items: z.array(z.object({ ...line, lineTotal: int })),
    subtotal: int, total: int, etaMinutes: int,
    requiresHighValueAck: z.boolean(), budget: int.nullable(), overBudget: z.boolean(),
  },
  order: order.shape,
  orders: { orders: z.array(order) },
  usual: {
    usual: z.array(z.object({
      dishId: z.string(), name: z.string(), restaurantId: z.string(), restaurantName: z.string(),
      price: int, orderCount: int,
    })),
  },
};
