export const IST_OFFSET_MINUTES = 5 * 60 + 30;
export const EARTH_RADIUS_KM = 6371;
export const AVG_DELIVERY_SPEED_KMH = 22;
export const MIN_TRAVEL_MINUTES = 5;

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface ClockOptions {
  now?: Date;
  enforceHours?: boolean;
}

// Real time, used for confirmation expiry and order status.
export function getEffectiveNow(explicitNow?: Date): Date {
  return explicitNow ?? new Date();
}

// DEMO_CLOCK moves only the clock used for opening hours.
export function getHoursNow(explicitNow?: Date): Date {
  if (explicitNow) return explicitNow;
  const demoClock = process.env.DEMO_CLOCK?.trim();
  if (demoClock) {
    const parsed = new Date(demoClock);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

export function shouldEnforceHours(explicit?: boolean): boolean {
  if (typeof explicit === "boolean") return explicit;
  const envVal = process.env.ENFORCE_HOURS?.trim().toLowerCase();
  if (envVal === "false" || envVal === "0" || envVal === "no") return false;
  return true;
}

export function getIstMinutesSinceMidnight(now: Date): number {
  const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  return (utcMinutes + IST_OFFSET_MINUTES) % (24 * 60);
}

function parseHhMm(value: string): number {
  const [h, m] = value.split(":").map(Number);
  if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) {
    throw new Error(`Invalid time string: ${value}`);
  }
  return h * 60 + m;
}

/**
 * Checks whether an "HH:MM-HH:MM" window (in IST) contains `now`.
 * Handles overnight ranges like "18:00-02:00".
 */
export function isWithinOpenHoursIst(openHours: string, now = getHoursNow()): boolean {
  const parts = openHours.split("-");
  if (parts.length !== 2) return false;
  const start = parseHhMm(parts[0]!);
  const end = parseHhMm(parts[1]!);
  const current = getIstMinutesSinceMidnight(now);

  if (start === end) return true; // 24h
  if (start < end) {
    return current >= start && current < end;
  }
  // Overnight wrap, e.g. 18:00-02:00
  return current >= start || current < end;
}

export function isRestaurantOpenNow(
  restaurant: { isOpen: boolean; openHours: string },
  opts: ClockOptions = {},
): boolean {
  // is_open=false always blocks regardless of ENFORCE_HOURS or clock.
  if (!restaurant.isOpen) return false;
  if (!shouldEnforceHours(opts.enforceHours)) return true;
  return isWithinOpenHoursIst(restaurant.openHours, getHoursNow(opts.now));
}

export function haversineKm(from: GeoPoint, to: GeoPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(to.lat - from.lat);
  const dLng = toRad(to.lng - from.lng);
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export function estimateTravelMinutes(from: GeoPoint, to: GeoPoint): number {
  const km = haversineKm(from, to);
  return Math.max(MIN_TRAVEL_MINUTES, Math.round((km / AVG_DELIVERY_SPEED_KMH) * 60));
}

export function computeEtaMinutes(maxPrepMinutes: number, from: GeoPoint, to: GeoPoint): number {
  return maxPrepMinutes + estimateTravelMinutes(from, to);
}

export type OrderStatus =
  | "placed"
  | "accepted"
  | "preparing"
  | "out_for_delivery"
  | "delivered"
  | "cancelled";

/**
 * Pure status derivation from placedAt, etaMinutes, cancelledAt, and current time (no cron needed).
 */
export function computeOrderStatus(
  order: { placedAt: Date; etaMinutes: number; cancelledAt: Date | null },
  now = getEffectiveNow(),
): OrderStatus {
  if (order.cancelledAt) return "cancelled";
  const elapsedMin = Math.max(0, (now.getTime() - order.placedAt.getTime()) / 60_000);
  const eta = Math.max(1, order.etaMinutes);
  if (elapsedMin >= eta) return "delivered";
  if (elapsedMin >= eta * 0.55) return "out_for_delivery";
  if (elapsedMin >= Math.min(3, eta * 0.15)) return "preparing";
  if (elapsedMin >= Math.min(1, eta * 0.05)) return "accepted";
  return "placed";
}
