import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import postgres from "postgres";
import * as schema from "./schema";

// Any Postgres driver with our schema, so tests can use PGlite.
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

let cached: { db: PostgresJsDatabase<typeof schema>; client: postgres.Sql } | undefined;

export function getDb() {
  if (!cached) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    // prepare: false is needed for Neon's pooled connection
    const client = postgres(url, { prepare: false, max: 5 });
    cached = { db: drizzle(client, { schema }), client };
  }
  return cached;
}
