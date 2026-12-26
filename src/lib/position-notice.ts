// Price notices for stocks the user holds.
//
// States how far the price has moved since purchase and stops there. The
// earlier version also sent sell signals based on the chart score, which
// did no better than chance in our tests.
//
// Pure module: no I/O, no clock, no DB.

import { POSITION_NOTICE_CONFIG } from "./config";
import type { PositionNotice } from "@/types";

/**
 * Returns null when the move is inside the normal range. Throws on a price
 * that isn't positive: a missing quote read as $0 would otherwise be
 * reported as a 100% loss.
 */
export function getPositionNotice(
  price: number,
  buyPrice: number
): PositionNotice | null {
  if (!(price > 0) || !(buyPrice > 0)) {
    throw new Error(
      `Position notice needs positive prices, got price=${price} buyPrice=${buyPrice}`
    );
  }
  const changePct = ((price - buyPrice) / buyPrice) * 100;
  const size = `${Math.abs(changePct).toFixed(1)}%`;
  if (changePct <= POSITION_NOTICE_CONFIG.lossPct) {
    return { kind: "loss", text: `Down ${size} since you bought` };
  }
  if (changePct >= POSITION_NOTICE_CONFIG.gainPct) {
    return { kind: "gain", text: `Up ${size} since you bought` };
  }
  return null;
}
