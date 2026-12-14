import { log } from "../utils/logger.js";

/** Min gap between Leap HTTP calls (~50/min with headroom under 60). */
const MIN_CALL_GAP_MS = Number(process.env.LEAP_MIN_CALL_GAP_MS || 1200);

let lastCallAt = 0;
let chain = Promise.resolve();
let webhookActive = 0;

export function beginWebhookWork() {
  webhookActive += 1;
}

export function endWebhookWork() {
  webhookActive = Math.max(0, webhookActive - 1);
}

export function isWebhookBusy() {
  return webhookActive > 0;
}

/**
 * Serialize Leap calls and pace by call (not by job). Honor 429 retry_after.
 * Does NOT wait on webhook-busy here — that would deadlock webhook→leapGet.
 * Backfill pauses separately via waitForWebhookIdle / isWebhookBusy.
 */
export function scheduleLeapCall(fn) {
  const run = async () => {
    const now = Date.now();
    const wait = Math.max(0, MIN_CALL_GAP_MS - (now - lastCallAt));
    if (wait > 0) await sleep(wait);

    lastCallAt = Date.now();
    try {
      return await fn();
    } catch (err) {
      if (err?.status === 429) {
        const retrySec = parseRetryAfter(err);
        log("Leap 429 — waiting before retry:", { retrySec });
        await sleep(retrySec * 1000);
        lastCallAt = Date.now();
        return await fn();
      }
      throw err;
    }
  };

  const next = chain.then(run, run);
  // Keep the chain alive even if a call fails.
  chain = next.catch(() => {});
  return next;
}

function parseRetryAfter(err) {
  const body = err?.body;
  const fromBody =
    body?.error?.retry_after ||
    body?.retry_after ||
    (typeof body?.error?.message === "string" &&
      body.error.message.match(/(\d+)\s*sec/i)?.[1]);
  const n = Number(fromBody);
  if (!Number.isNaN(n) && n > 0) return Math.min(n + 1, 60);
  return 15;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
