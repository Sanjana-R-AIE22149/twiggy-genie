import { ALLERGENS, normalizeAllergens, stricterDiet, type Diet } from "../core/diet";

/** Limits the user typed in chat. Stored with Genie's replies and enforced in code. */
export interface ChatRestrictions {
  allergens: string[];
  maxTotal: number | null;
  diet?: Diet; // only set when stated; tightens the profile diet
}

export const NO_RESTRICTIONS: ChatRestrictions = { allergens: [], maxTotal: null };

function lookup(words: string): string[] {
  try {
    return normalizeAllergens([words]);
  } catch {
    return []; // not an allergen word, e.g. "no onion"
  }
}

// Reads a list such as "peanuts, tree nuts and dairy" from the start of `words`.
function readList(words: string[]): string[] {
  const found: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const two = i + 1 < words.length ? lookup(`${words[i]} ${words[i + 1]}`) : [];
    if (two.length) {
      found.push(...two);
      i++;
      continue;
    }
    const one = lookup(words[i]!);
    if (one.length) found.push(...one);
    else if (!["and", "or", "aur", ",", "any", "to"].includes(words[i]!)) break;
  }
  return found;
}

function parseAllergens(text: string): string[] {
  const words = text.match(/[a-z_]+|[,.;!?]/g) ?? [];
  const found: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    // Before the allergen: "no X", "without X", "allergic to X", "bina X"
    if (["no", "without", "avoid", "bina", "allergic"].includes(word)) found.push(...readList(words.slice(i + 1)));
    // After the allergen: "X allergy", "X free", "X nahi", "X mat"
    if (["allergy", "allergies", "free", "nahi", "nahin", "mat"].includes(word) && i > 0) {
      const two = i > 1 ? lookup(`${words[i - 2]} ${words[i - 1]}`) : [];
      found.push(...(two.length ? two : lookup(words[i - 1]!)));
    }
  }
  return found;
}

function parseMaxTotal(text: string): number | null {
  const amount = String.raw`(?:₹|rs\.?|inr)?\s*(\d{2,6})\b(?!\s*(?:min|km|hour|hr|cal))`;
  const patterns = [
    new RegExp(String.raw`\b(?:under|below|within|less than|max(?:imum)?|upto|up to|budget(?: of| is)?)\s*${amount}`, "g"),
    new RegExp(String.raw`${amount}\s*(?:rupees\s*|rs\s*)?(?:ke andar|se kam|tak\b|or less|max\b)`, "g"),
  ];
  const matches = patterns.flatMap((re) => [...text.matchAll(re)]).sort((a, b) => a.index - b.index);
  const last = matches.at(-1);
  return last ? Number(last[1]) : null;
}

// Only statements about the eater count: "one veg and one chicken biryani" restricts nothing.
function parseDiet(text: string): { diet?: Diet; allergens: string[] } {
  const me = String.raw`\b(?:i am|i'm|im|we are|we're|main|hum)\s+(?:a\s+)?(?:strict\s+|pure\s+)?`;
  const has = (re: string) => new RegExp(re).test(text);
  if (has(String.raw`${me}vegan\b|\bvegan only\b`)) return { diet: "veg", allergens: ["dairy", "egg"] };
  if (has(String.raw`${me}jain\b|\bjain (?:food|only)\b|\b(?:only|something|kuch|sirf) jain\b`)) return { diet: "jain", allergens: [] };
  if (
    has(String.raw`${me}(?:veg|vegetarian)\b`) ||
    has(String.raw`\b(?:only|pure|sirf|something|kuch) (?:pure )?(?:veg|vegetarian)\b|\b(?:veg|vegetarian) only\b|\bno (?:meat|non ?veg)\b`)
  ) return { diet: "veg", allergens: [] };
  if (has(String.raw`${me}eggetarian\b`)) return { diet: "eggetarian", allergens: [] };
  return { allergens: [] };
}

/** Allergens only accumulate, and a stated diet only gets stricter. A newly stated spending limit replaces the old one. */
export function addRestrictions(previous: ChatRestrictions, message: string): ChatRestrictions {
  const text = message.toLowerCase().replace(/’/g, "'").replace(/(\d),(\d{3})/g, "$1$2").replace(/-/g, " ");
  const stated = parseDiet(text);
  const allergens = new Set([...previous.allergens, ...parseAllergens(text), ...stated.allergens]);
  const diet = stated.diet ? stricterDiet(previous.diet ?? "nonveg", stated.diet) : previous.diet;
  return {
    allergens: ALLERGENS.filter((a) => allergens.has(a)),
    maxTotal: parseMaxTotal(text) ?? previous.maxTotal,
    ...(diet ? { diet } : {}),
  };
}
