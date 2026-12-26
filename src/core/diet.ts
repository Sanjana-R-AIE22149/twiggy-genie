import { AppError } from "./errors";

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export type VegType = "veg" | "egg" | "nonveg";

export interface DishDietaryInfo {
  id: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: string[];
}

export interface DietaryConstraints {
  diet: Diet;
  allergens: string[];
}

// The words used in the dataset.
export const ALLERGENS = ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"] as const;

const ALIASES: Record<string, string[]> = {
  milk: ["dairy"], lactose: ["dairy"], eggs: ["egg"], wheat: ["gluten"],
  peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"],
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  tree_nuts: ["tree_nut"], cashew: ["tree_nut"], cashews: ["tree_nut"], almond: ["tree_nut"], almonds: ["tree_nut"],
  prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"], seafood: ["shellfish"],
  soya: ["soy"], tofu: ["soy"],
};

// Unknown words are rejected: ignoring one would silently block nothing.
export function normalizeAllergens(list: readonly string[]): string[] {
  const out = new Set<string>();
  for (const item of list) {
    const key = item.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (!key || key === "none") continue;
    const mapped = ALIASES[key] ?? ((ALLERGENS as readonly string[]).includes(key) ? [key] : undefined);
    if (!mapped) {
      throw new AppError("UNKNOWN_ALLERGEN", `Unknown allergen "${item}". Use one of: ${ALLERGENS.join(", ")}`, 400);
    }
    for (const a of mapped) out.add(a);
  }
  return [...out];
}

/**
 * Merges profile allergens with temporary chat-level restrictions.
 * Profile restrictions can never be removed by chat input.
 */
export function mergeAllergens(profileAllergens: readonly string[], extraAllergens: readonly string[] = []): string[] {
  return normalizeAllergens([...profileAllergens, ...extraAllergens]);
}

const STRICTEST_FIRST: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];

/** A diet stated in chat can tighten the profile diet, never loosen it. */
export function stricterDiet(profile: Diet, extra?: Diet | null): Diet {
  if (!extra) return profile;
  return STRICTEST_FIRST.indexOf(extra) < STRICTEST_FIRST.indexOf(profile) ? extra : profile;
}

/**
 * Diet rules:
 * - veg: veg only
 * - jain: veg AND jain_friendly
 * - eggetarian: veg + egg
 * - nonveg: all
 */
export function isDishAllowedForDiet(dish: Pick<DishDietaryInfo, "vegType" | "jainFriendly">, diet: Diet): boolean {
  switch (diet) {
    case "veg":
      return dish.vegType === "veg";
    case "jain":
      return dish.vegType === "veg" && dish.jainFriendly;
    case "eggetarian":
      return dish.vegType === "veg" || dish.vegType === "egg";
    case "nonveg":
      return true;
  }
}

export function findAllergenConflicts(
  dish: Pick<DishDietaryInfo, "allergens">,
  blockedAllergens: readonly string[],
): string[] {
  const blocked = new Set(normalizeAllergens(blockedAllergens));
  if (blocked.size === 0) return [];
  const dishAllergens = normalizeAllergens(dish.allergens);
  return dishAllergens.filter((a) => blocked.has(a));
}

export function assertDishAllowed(
  dish: DishDietaryInfo,
  profile: DietaryConstraints,
  extraAllergens: readonly string[] = [],
  extraDiet?: Diet,
): void {
  const diet = stricterDiet(profile.diet, extraDiet);
  if (!isDishAllowedForDiet(dish, diet)) {
    throw new AppError(
      "DIET_VIOLATION",
      `Dish "${dish.name}" (${dish.id}) is not allowed for diet "${diet}"`,
      422,
      { dishId: dish.id, dishName: dish.name, diet, vegType: dish.vegType, jainFriendly: dish.jainFriendly },
    );
  }
  const effectiveAllergens = mergeAllergens(profile.allergens, extraAllergens);
  const conflicts = findAllergenConflicts(dish, effectiveAllergens);
  if (conflicts.length > 0) {
    throw new AppError(
      "ALLERGEN_CONFLICT",
      `Dish "${dish.name}" (${dish.id}) contains restricted allergen(s): ${conflicts.join(", ")}`,
      422,
      { dishId: dish.id, dishName: dish.name, conflicts },
    );
  }
}

/**
 * Returns SQL-safe list of allowed veg_type values for filtering dishes.
 */
export function allowedVegTypes(diet: Diet): VegType[] {
  switch (diet) {
    case "veg":
    case "jain":
      return ["veg"];
    case "eggetarian":
      return ["veg", "egg"];
    case "nonveg":
      return ["veg", "egg", "nonveg"];
  }
}
