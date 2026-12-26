/**
 * Cron Alert Checker
 *
 * Run this on a schedule (every 5 min during market hours):
 *   - crontab: *​/5 9-16 * * 1-5 cd /path/to/stockpulse && npx tsx src/lib/cron-alerts.ts
 *   - Or use a process manager like pm2
 *
 * What it does:
 *   1. Gets the current price of every open position
 *   2. Sends a push notification via ntfy.sh when a position is far below
 *      or above its purchase price, once per position (see `position-alerts.ts`)
 *
 * It sends no buy or sell signals: none passed our tests (DONE.md, 16.2).
 */

import { PrismaClient } from "@prisma/client";
import { alertOnPosition } from "./position-alerts";

async function main() {
  const db = new PrismaClient();

  console.log(`[${new Date().toISOString()}] Running alert check...`);

  try {
    const positions = await db.position.findMany({
      where: { status: "open" },
    });

    for (const pos of positions) {
      try {
        console.log(`  ${pos.symbol}: ${await alertOnPosition(pos)}`);
      } catch (err) {
        console.error(`  ❌ Error checking ${pos.symbol}:`, err);
      }

      // Rate limit: wait 1s between stocks
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally {
    await db.$disconnect();
  }

  console.log(`[${new Date().toISOString()}] Alert check complete.\n`);
}

main().catch(console.error);
