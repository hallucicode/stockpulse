// ─── Push notifications via ntfy.sh ───
// Free, no signup, works on any device
// 1. Set NTFY_TOPIC in .env (e.g. "stockpulse-john-alerts")
// 2. Install ntfy app on phone or subscribe at https://ntfy.sh/YOUR_TOPIC

import { log } from "./logger";
import type { PositionNotice } from "@/types";

const NTFY_TOPIC = process.env.NTFY_TOPIC;

interface NotifyOptions {
  title: string;
  message: string;
  priority?: 1 | 2 | 3 | 4 | 5; // 1=min, 3=default, 5=urgent
  tags?: string[];
  url?: string;
}

/** Returns true only when ntfy.sh accepted the message. */
export async function sendPushNotification(
  opts: NotifyOptions
): Promise<boolean> {
  if (!NTFY_TOPIC) {
    log.info("notifications", "skip.no-topic", {
      title: opts.title,
      message: opts.message,
    });
    return false;
  }

  try {
    const res = await fetch(`https://ntfy.sh/${NTFY_TOPIC}`, {
      method: "POST",
      headers: {
        Title: opts.title,
        Priority: String(opts.priority ?? 3),
        Tags: (opts.tags ?? []).join(","),
        ...(opts.url ? { Click: opts.url } : {}),
      },
      body: opts.message,
    });
    if (!res.ok) throw new Error(`ntfy.sh answered HTTP ${res.status}`);
    return true;
  } catch (err) {
    // Non-fatal: a failed push shouldn't break the caller. Logged so we can
    // diagnose ntfy.sh outages or topic mis-config.
    log.warn("notifications", "send.failure", { error: err, title: opts.title });
    return false;
  }
}

// ─── Stock-specific notifications ───

/**
 * Tell the user that a stock they hold moved a lot since they bought it.
 * The title is plain text because it travels in an HTTP header, and fetch
 * refuses emoji there. ntfy turns the tags into emoji.
 */
export function notifyPositionNotice(symbol: string, notice: PositionNotice) {
  const isLoss = notice.kind === "loss";
  return sendPushNotification({
    title: `${symbol}: ${notice.text}`,
    message: "This is a price notice for a stock you hold. It isn't advice.",
    priority: isLoss ? 5 : 3,
    tags: [isLoss ? "chart_with_downwards_trend" : "chart_with_upwards_trend"],
  });
}
