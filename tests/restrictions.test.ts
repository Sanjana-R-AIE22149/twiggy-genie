import { describe, expect, it } from "vitest";
import { addRestrictions, NO_RESTRICTIONS } from "../src/agent/restrictions";

const read = (m: string) => addRestrictions(NO_RESTRICTIONS, m);

describe("chat restrictions", () => {
  it.each([
    ["something spicy under ₹300 in 30 minutes, no peanuts", ["peanut"], 300],
    ["I'm allergic to tree nuts and dairy", ["dairy", "tree_nut"], null],
    ["nut-free dessert below Rs. 150", ["peanut", "tree_nut"], 150],
    ["peanut mat dalna, 300 ke andar", ["peanut"], 300],
    ["bina soy ke, budget 1,500", ["soy"], 1500],
    ["I have a shellfish allergy", ["shellfish"], null],
    ["no onion, deliver under 30 mins", [], null],
    ["no problem, two naan please", [], null],
  ])("%s", (message, allergens, maxTotal) => {
    expect(read(message)).toEqual({ allergens, maxTotal });
  });

  it.each([
    ["order something spicy, I'm vegetarian", "veg"],
    ["I’m jain", "jain"],
    ["kuch veg aur spicy mangwa do", "veg"],
    ["main pure veg hoon", "veg"],
    ["no non-veg please", "veg"],
    ["I am not vegetarian", undefined],
    ["one veg biryani and one chicken biryani", undefined],
    ["get me a non veg platter", undefined],
  ])("diet: %s", (message, diet) => {
    expect(read(message).diet).toBe(diet);
  });

  it("never loosens a stated diet", () => {
    expect(addRestrictions(read("I'm jain"), "only veg").diet).toBe("jain");
  });

  it("keeps allergens and takes the newest limit", () => {
    const first = read("no dairy, under 300");
    expect(addRestrictions(first, "ok make it under 500")).toEqual({ allergens: ["dairy"], maxTotal: 500 });
  });
});
