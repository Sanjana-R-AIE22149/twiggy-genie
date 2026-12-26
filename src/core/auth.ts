import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Db } from "../db/index";
import { apiTokens, profiles, restaurants, users } from "../db/schema";
import { normalizeAllergens, type Diet } from "./diet";
import { AppError } from "./errors";

export const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const EVAL_TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateToken(prefix = "twg"): { token: string; tokenHash: string } {
  const raw = randomBytes(24).toString("base64url");
  const token = `${prefix}_${raw}`;
  return { token, tokenHash: hashToken(token) };
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const [salt, hex] = parts;
  if (!salt || !hex) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(hex, "hex");
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export interface UserProfile {
  userId: string;
  diet: Diet;
  allergens: string[];
  budget: number | null;
  city: string;
  address: string;
  lat: number;
  lng: number;
}

export interface AuthContext {
  userId: string;
  email: string | null;
  isEval: boolean;
  profile: UserProfile;
}

export async function getCityCenter(db: Db, city: string): Promise<{ city: string; lat: number; lng: number }> {
  const rows = await db
    .select({
      city: restaurants.city,
      avgLat: sql<number>`avg(${restaurants.lat})::double precision`,
      avgLng: sql<number>`avg(${restaurants.lng})::double precision`,
    })
    .from(restaurants)
    .where(sql`lower(${restaurants.city}) = lower(${city})`)
    .groupBy(restaurants.city);

  const row = rows[0];
  if (!row || row.avgLat === null || row.avgLng === null) {
    throw new AppError("CITY_NOT_FOUND", `Unknown city "${city}". Supported cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.`, 400);
  }
  return { city: row.city, lat: Number(row.avgLat), lng: Number(row.avgLng) };
}

export async function getProfile(db: Db, userId: string): Promise<UserProfile> {
  const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId));
  if (!profile) {
    throw new AppError("PROFILE_NOT_FOUND", "User profile not found", 404);
  }
  return profile;
}

export async function updateProfile(
  db: Db,
  userId: string,
  patch: {
    diet?: Diet;
    allergens?: string[];
    budget?: number | null;
    city?: string;
    address?: string;
    lat?: number;
    lng?: number;
  },
): Promise<UserProfile> {
  const existing = await getProfile(db, userId);
  let city = patch.city ?? existing.city;
  let lat = patch.lat ?? existing.lat;
  let lng = patch.lng ?? existing.lng;

  if (patch.city && patch.city.toLowerCase() !== existing.city.toLowerCase() && (patch.lat === undefined || patch.lng === undefined)) {
    const center = await getCityCenter(db, patch.city);
    city = center.city;
    lat = center.lat;
    lng = center.lng;
  }

  const [updated] = await db
    .update(profiles)
    .set({
      diet: patch.diet ?? existing.diet,
      allergens: patch.allergens !== undefined ? normalizeAllergens(patch.allergens) : existing.allergens,
      budget: patch.budget !== undefined ? patch.budget : existing.budget,
      city,
      address: patch.address ?? existing.address,
      lat,
      lng,
    })
    .where(eq(profiles.userId, userId))
    .returning();

  return updated!;
}

export async function issueApiToken(db: Db, userId: string, ttlMs = TOKEN_TTL_MS): Promise<{ token: string; expiresAt: Date }> {
  const { token, tokenHash } = generateToken("twg");
  const expiresAt = new Date(Date.now() + ttlMs);
  await db.insert(apiTokens).values({ tokenHash, userId, expiresAt });
  return { token, expiresAt };
}

export async function signupUser(
  db: Db,
  input: {
    email: string;
    password: string;
    diet: Diet;
    allergens?: string[];
    budget?: number | null;
    city: string;
    address: string;
    lat?: number;
    lng?: number;
  },
): Promise<{ userId: string; email: string; token: string; expiresAt: Date; profile: UserProfile }> {
  const email = input.email.trim().toLowerCase();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (existing) {
    throw new AppError("EMAIL_EXISTS", "An account with this email already exists", 409);
  }

  const center = await getCityCenter(db, input.city);
  const lat = input.lat ?? center.lat;
  const lng = input.lng ?? center.lng;

  const passwordHash = hashPassword(input.password);
  const [user] = await db
    .insert(users)
    .values({ email, passwordHash, isEval: false })
    .returning({ id: users.id });

  const [profile] = await db
    .insert(profiles)
    .values({
      userId: user!.id,
      diet: input.diet,
      allergens: normalizeAllergens(input.allergens ?? []),
      budget: input.budget ?? null,
      city: center.city,
      address: input.address.trim(),
      lat,
      lng,
    })
    .returning();

  const { token, expiresAt } = await issueApiToken(db, user!.id, TOKEN_TTL_MS);
  return { userId: user!.id, email, token, expiresAt, profile: profile! };
}

export async function loginUser(
  db: Db,
  input: { email: string; password: string },
): Promise<{ userId: string; email: string; token: string; expiresAt: Date; profile: UserProfile }> {
  const email = input.email.trim().toLowerCase();
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user || !user.passwordHash || !verifyPassword(input.password, user.passwordHash)) {
    throw new AppError("INVALID_CREDENTIALS", "Invalid email or password", 401);
  }
  const profile = await getProfile(db, user.id);
  const { token, expiresAt } = await issueApiToken(db, user.id, TOKEN_TTL_MS);
  return { userId: user.id, email, token, expiresAt, profile };
}

export async function createEvalUserToken(
  db: Db,
  input: {
    diet: Diet;
    allergens?: string[];
    budget?: number | null;
    city: string;
    address?: string;
  },
): Promise<{ userId: string; token: string; expiresAt: Date; profile: UserProfile }> {
  const center = await getCityCenter(db, input.city);
  const [user] = await db
    .insert(users)
    .values({ email: null, passwordHash: null, isEval: true })
    .returning({ id: users.id });

  const [profile] = await db
    .insert(profiles)
    .values({
      userId: user!.id,
      diet: input.diet,
      allergens: normalizeAllergens(input.allergens ?? []),
      budget: input.budget ?? null,
      city: center.city,
      address: input.address?.trim() || `${center.city} City Centre`,
      lat: center.lat,
      lng: center.lng,
    })
    .returning();

  const { token, expiresAt } = await issueApiToken(db, user!.id, EVAL_TOKEN_TTL_MS);
  return { userId: user!.id, token, expiresAt, profile: profile! };
}

export async function authenticateToken(db: Db, token: string, now = new Date()): Promise<AuthContext> {
  if (!token || !token.trim()) {
    throw new AppError("UNAUTHORIZED", "Missing bearer token", 401);
  }
  const tokenHash = hashToken(token.trim());
  const rows = await db
    .select({
      userId: users.id,
      email: users.email,
      isEval: users.isEval,
      expiresAt: apiTokens.expiresAt,
      profile: profiles,
    })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .innerJoin(profiles, eq(profiles.userId, users.id))
    .where(and(eq(apiTokens.tokenHash, tokenHash), gt(apiTokens.expiresAt, now)));

  const row = rows[0];
  if (!row) {
    throw new AppError("UNAUTHORIZED", "Invalid or expired bearer token", 401);
  }
  return {
    userId: row.userId,
    email: row.email,
    isEval: row.isEval,
    profile: row.profile,
  };
}

export function extractBearerToken(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() || null;
}
