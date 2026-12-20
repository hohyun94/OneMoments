import { loadConfig } from "../dist/config.js";
import { createDb } from "../dist/db/client.js";
import { cleanupExpiredLocationShares } from "../dist/services/locationShares.js";

const config = loadConfig();
const { db, pool } = createDb(config);
const olderThan = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

let deleted = 0;
try {
  for (let batch = 0; batch < 20; batch += 1) {
    const result = await cleanupExpiredLocationShares(db, {
      olderThan,
      limit: 200,
    });
    deleted += result.deleted;
    if (result.deleted === 0) break;
  }
  console.log(
    JSON.stringify({
      level: "info",
      event: "location_cleanup",
      retentionDays: 7,
      deletedShares: deleted,
    }),
  );
} finally {
  await pool.end();
}
