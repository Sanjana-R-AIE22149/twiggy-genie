import { sql } from "drizzle-orm";
import { getDb } from "../../../db/index";
import { jsonOk, withApiHandler } from "../_lib/http";

export const GET = withApiHandler(async () => {
  const { db } = getDb();
  await db.execute(sql`select 1`);
  return jsonOk({ ok: true, service: "twiggy-genie" });
});
