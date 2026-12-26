import { config } from "dotenv";
import { getDb } from "../src/db/index";
import { seed } from "../src/db/seed";

config({ path: [".env.local", ".env"], quiet: true });

const { db, client } = getDb();
try {
  console.log("Seeded", await seed(db));
} finally {
  await client.end();
}
