// Sends price notices for held stocks to the user's phone (edge module).
//
// Each position gets at most one loss and one gain notice. The check runs
// every few minutes, so without the memory in the `Alert` table a stock
// that stays down would send a notice each time.

import { db } from "./db";
import { log } from "./logger";
import { getQuote } from "./market-data";
import { notifyPositionNotice } from "./notifications";
import { getPositionNotice } from "./position-notice";
import type { PositionNotice } from "@/types";

export interface HeldPosition {
  id: string;
  symbol: string;
  buyPrice: number;
}

export type PositionAlertOutcome =
  | "nothing-to-report"
  | "already-sent"
  | "sent"
  | "not-sent";

function alertKey(position: HeldPosition, kind: PositionNotice["kind"]) {
  return {
    symbol: position.symbol,
    type: `position_${kind}`,
    condition: `position:${position.id}`,
  };
}

/** Check one position. A failed send isn't recorded, so it's retried. */
export async function alertOnPosition(
  position: HeldPosition
): Promise<PositionAlertOutcome> {
  const { price } = await getQuote(position.symbol);
  const notice = getPositionNotice(price, position.buyPrice);
  if (!notice) return "nothing-to-report";

  const key = alertKey(position, notice.kind);
  if (await db.alert.findFirst({ where: key })) return "already-sent";

  const sent = await notifyPositionNotice(position.symbol, notice);
  if (!sent) return "not-sent";

  await db.alert.create({
    data: { ...key, triggered: true, triggeredAt: new Date() },
  });
  log.info("position-alerts", "sent", {
    symbol: position.symbol,
    kind: notice.kind,
  });
  return "sent";
}
