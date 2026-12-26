// The whole message must be a confirmation. "yes but make it two" is a change, not a yes.
const YES_WORDS = new Set([
  "yes", "yeah", "yep", "yup", "ok", "okay", "confirm", "confirmed", "proceed", "sure",
  "haan", "han", "ha", "haanji", "pakka", "chalo", "kardo", "theek", "thik",
]);
const YES_PHRASES = ["go ahead", "place the order", "place order", "place it", "order it", "do it", "kar do"];
const FILLER = new Set(["please", "pls", "plz", "thanks", "ji", "hai", "bhai", "now", "then"]);

export function isExplicitYes(message: string): boolean {
  let norm = message
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}']+/gu, " ")
    .trim();
  if (!norm) return false;

  let found = false;
  for (const phrase of YES_PHRASES) {
    const re = new RegExp(`\\b${phrase}\\b`, "g");
    if (re.test(norm)) {
      found = true;
      norm = norm.replace(re, " ");
    }
  }
  for (const word of norm.split(" ").filter(Boolean)) {
    if (YES_WORDS.has(word)) found = true;
    else if (!FILLER.has(word)) return false;
  }
  return found;
}

/** The preview shown to the user in Genie's previous reply. Stored server-side with that reply. */
export interface PendingOrder {
  confirmationId: string;
  cartVersion: number;
  total: number;
  requiresHighValueAck: boolean;
  overBudget: boolean;
  askedTwice: boolean; // the user was already asked for the second yes
}

export const needsSecondYes = (p: PendingOrder) => p.requiresHighValueAck || p.overBudget;

export interface ApprovalContext {
  latestUserMessage: string;
  previewShownBeforeTurn: boolean;
}

export function canExecutePlaceOrder(ctx: ApprovalContext): { ok: true } | { ok: false; reason: string } {
  if (!ctx.previewShownBeforeTurn) {
    return {
      ok: false,
      reason:
        "You must call preview_order, present the order summary (items, total, ETA, address) to the user, and wait for their explicit yes in a subsequent message before calling place_order.",
    };
  }

  if (!isExplicitYes(ctx.latestUserMessage)) {
    return {
      ok: false,
      reason:
        "The user's latest message is not an explicit confirmation ('yes', 'confirm', 'haan', etc.). Ask the user to confirm before placing the order.",
    };
  }

  return { ok: true };
}
