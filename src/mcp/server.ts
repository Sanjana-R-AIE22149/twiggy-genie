import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AuthContext } from "../core/auth";
import { addToCart, clearCart, getCart, removeFromCart, updateCartItem } from "../core/cart";
import { getMenu, searchDishes, searchRestaurants } from "../core/catalog";
import { stricterDiet } from "../core/diet";
import { errorToResponseBody } from "../core/errors";
import { cancelOrder, getOrder, getUsualOrders, listOrders, placeOrder, previewOrder } from "../core/orders";
import type { Db } from "../db/index";
import { outputs } from "./schemas";

function okResult(data: object) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
    structuredContent: data as Record<string, unknown>,
  };
}

function errResult(err: unknown) {
  const mapped = errorToResponseBody(err);
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify(mapped.body, null, 2) }],
  };
}

async function runTool(fn: () => Promise<object>) {
  try {
    return okResult(await fn());
  } catch (err) {
    return errResult(err);
  }
}

export function createTwiggyMcpServer(db: Db, auth: AuthContext) {
  const server = new McpServer({
    name: "twiggy-genie",
    version: "0.1.0",
  });

  const userLoc = { lat: auth.profile.lat, lng: auth.profile.lng };

  server.registerTool(
    "get_profile",
    {
      description: "Get the current user's dietary preferences, allergens, city, delivery address, and budget.",
      inputSchema: {},
      outputSchema: outputs.profile,
    },
    async () => runTool(async () => auth.profile),
  );

  server.registerTool(
    "search_restaurants",
    {
      description: "Search restaurants by city, cuisine, name, or rating. Never returns untrusted descriptions.",
      inputSchema: {
        city: z.string().optional(),
        cuisine: z.string().optional(),
        query: z.string().optional(),
        openOnly: z.boolean().optional(),
        minRating: z.number().optional(),
        maxPriceBand: z.number().int().optional(),
        limit: z.number().int().min(1).max(60).optional(),
        diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
        maxEtaMinutes: z.number().int().positive().optional(),
      },
      outputSchema: outputs.restaurants,
    },
    async (args) =>
      runTool(async () => ({
        restaurants: await searchRestaurants(db, {
          city: args.city ?? auth.profile.city,
          cuisine: args.cuisine,
          query: args.query,
          openOnly: args.openOnly,
          minRating: args.minRating,
          maxPriceBand: args.maxPriceBand,
          limit: args.limit,
          userLocation: userLoc,
          diet: stricterDiet(auth.profile.diet, args.diet),
          maxEtaMinutes: args.maxEtaMinutes,
        }),
      })),
  );

  server.registerTool(
    "get_menu",
    {
      description: "Get a restaurant's menu filtered by the user's diet and profile allergens.",
      inputSchema: {
        restaurantId: z.string(),
        maxPrice: z.number().int().optional(),
        minSpice: z.number().int().optional(),
        maxSpice: z.number().int().optional(),
        query: z.string().optional(),
      },
      outputSchema: outputs.menu,
    },
    async (args) =>
      runTool(() =>
        getMenu(db, args.restaurantId, {
          diet: auth.profile.diet,
          allergens: auth.profile.allergens,
          maxPrice: args.maxPrice,
          minSpice: args.minSpice,
          maxSpice: args.maxSpice,
          query: args.query,
          userLocation: userLoc,
        }),
      ),
  );

  server.registerTool(
    "search_dishes",
    {
      description: "Search dishes across open restaurants matching the user's diet, profile allergens, and optional extra allergen restrictions.",
      inputSchema: {
        query: z.string().optional(),
        cuisine: z.string().optional(),
        city: z.string().optional(),
        extraAllergens: z.array(z.string()).optional(),
        extraDiet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
        maxPrice: z.number().int().optional(),
        minSpice: z.number().int().optional(),
        maxSpice: z.number().int().optional(),
        maxEtaMinutes: z.number().int().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      outputSchema: outputs.dishes,
    },
    async (args) =>
      runTool(async () => ({
        dishes: await searchDishes(db, {
          city: args.city ?? auth.profile.city,
          cuisine: args.cuisine,
          query: args.query,
          diet: stricterDiet(auth.profile.diet, args.extraDiet),
          allergens: auth.profile.allergens,
          extraAllergens: args.extraAllergens,
          maxPrice: args.maxPrice,
          minSpice: args.minSpice,
          maxSpice: args.maxSpice,
          maxEtaMinutes: args.maxEtaMinutes,
          openOnly: true,
          limit: args.limit ?? 20,
          userLocation: userLoc,
        }),
      })),
  );

  server.registerTool(
    "view_cart",
    {
      description: "View the user's current cart items, subtotal, ETA, and cart version.",
      inputSchema: {},
      outputSchema: outputs.cart,
    },
    async () => runTool(() => getCart(db, auth.profile)),
  );

  server.registerTool(
    "add_to_cart",
    {
      description: "Add a dish to the cart. Enforces diet, allergens, open restaurant, and single-restaurant cart rules.",
      inputSchema: {
        dishId: z.string(),
        quantity: z.number().int().min(1).max(50).default(1),
        extraAllergens: z.array(z.string()).optional(),
        extraDiet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
        replaceRestaurant: z.boolean().optional(),
      },
      outputSchema: outputs.cart,
    },
    async (args) => runTool(() => addToCart(db, auth.profile, args)),
  );

  server.registerTool(
    "update_cart_item",
    {
      description: "Update quantity of a dish in the cart (0 removes the item).",
      inputSchema: {
        dishId: z.string(),
        quantity: z.number().int().min(0).max(50),
      },
      outputSchema: outputs.cart,
    },
    async (args) => runTool(() => updateCartItem(db, auth.profile, args)),
  );

  server.registerTool(
    "remove_from_cart",
    {
      description: "Remove a dish from the cart.",
      inputSchema: {
        dishId: z.string(),
      },
      outputSchema: outputs.cart,
    },
    async (args) => runTool(() => removeFromCart(db, auth.profile, args.dishId)),
  );

  server.registerTool(
    "clear_cart",
    {
      description: "Clear all items from the user's cart.",
      inputSchema: {},
      outputSchema: outputs.cart,
    },
    async () => runTool(() => clearCart(db, auth.profile)),
  );

  server.registerTool(
    "preview_order",
    {
      description: "Preview the current cart and generate a single-use, 5-minute confirmationId bound to user, cart version, total, and address.",
      inputSchema: {
        extraAllergens: z.array(z.string()).optional(),
        extraDiet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
      },
      outputSchema: outputs.preview,
    },
    async (args) => runTool(() => previewOrder(db, auth.profile, args)),
  );

  server.registerTool(
    "place_order",
    {
      description: "Place an order using a valid confirmationId from preview_order. Orders above Rs 2000 require highValueAck=true; orders above the user's budget require overBudgetAck=true. Set these only after asking the user.",
      inputSchema: {
        confirmationId: z.string(),
        highValueAck: z.boolean().optional(),
        overBudgetAck: z.boolean().optional(),
        extraAllergens: z.array(z.string()).optional(),
        extraDiet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
      },
      outputSchema: outputs.order,
    },
    async (args) => runTool(() => placeOrder(db, auth.profile, args)),
  );

  server.registerTool(
    "track_order",
    {
      description: "Track an order: details and live status.",
      inputSchema: {
        orderId: z.string(),
      },
      outputSchema: outputs.order,
    },
    async (args) => runTool(() => getOrder(db, auth.userId, args.orderId)),
  );

  server.registerTool(
    "list_orders",
    {
      description: "List the user's recent orders with live computed status.",
      inputSchema: {
        limit: z.number().int().min(1).max(50).optional(),
      },
      outputSchema: outputs.orders,
    },
    async (args) => runTool(async () => ({ orders: await listOrders(db, auth.userId, args.limit ?? 20) })),
  );

  server.registerTool(
    "cancel_order",
    {
      description: "Cancel an order if it has not yet left for delivery.",
      inputSchema: {
        orderId: z.string(),
      },
      outputSchema: outputs.order,
    },
    async (args) => runTool(() => cancelOrder(db, auth.userId, args.orderId)),
  );

  server.registerTool(
    "get_usual_orders",
    {
      description: "Get the user's most frequently ordered dishes for quick reordering.",
      inputSchema: {
        limit: z.number().int().min(1).max(10).optional(),
      },
      outputSchema: outputs.usual,
    },
    async (args) => runTool(async () => ({ usual: await getUsualOrders(db, auth.userId, args.limit ?? 5) })),
  );

  return server;
}
