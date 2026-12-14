import "dotenv/config";

function cleanCustomerId(id) {
  return String(id || "").replace(/-/g, "").trim();
}

export const config = {
  port: Number(process.env.PORT || 3000),
  webhookSecret: process.env.WEBHOOK_SECRET || "",
  leapApiToken: process.env.LEAP_API_TOKEN || "",
  leapBaseUrl:
    process.env.LEAP_BASE_URL ||
    process.env.LEAP_URL ||
    "https://api.jobprogress.com/api/v3",
  soldStageName: process.env.SOLD_STAGE_NAME || "Contract Paperwork",

  googleServiceAccountBase64: process.env.GOOGLE_SERVICE_ACCOUNT_BASE64 || "",
  googleAdsCustomerId: cleanCustomerId(process.env.GOOGLE_ADS_CUSTOMER_ID),
  googleConversionActionId: String(
    process.env.GOOGLE_CONVERSION_ACTION_ID || "",
  ).trim(),
  googleCurrency: process.env.GOOGLE_CURRENCY || "USD",
  googleEventSource: process.env.GOOGLE_EVENT_SOURCE || "WEB",
  googleAdsTimezone: process.env.GOOGLE_ADS_TIMEZONE || "America/New_York",

  backfillEnabled: process.env.BACKFILL_ENABLED !== "0",
  // Default: hourly recompute from Leap (survives restarts; no disk).
  backfillIntervalMs: Number(
    process.env.BACKFILL_INTERVAL_MS || 60 * 60 * 1000,
  ),
  // ~2 Leap GETs per job; 1200ms keeps well under 60 req/min.
  backfillJobDelayMs: Number(process.env.BACKFILL_JOB_DELAY_MS || 1200),
  // Until explicitly approved, backfill only validateOnly (no live Google writes).
  // Set BACKFILL_VALIDATE_ONLY=0 to allow live restatements.
  backfillValidateOnly: process.env.BACKFILL_VALIDATE_ONLY !== "0",
  // Cap live (or validated) Google writes per backfill run. 0 = unlimited.
  // Use 3 for the first live batch so a full 90-day scan cannot dump ~15 at once.
  backfillMaxLivePerRun: Number(process.env.BACKFILL_MAX_LIVE_PER_RUN || 0),
  // If set, only these job IDs may be uploaded/validated by backfill (still scanned).
  // Example first batch: Christopher Tomaszewski, Melissa Cutler, Rick Stewart.
  backfillAllowlistJobIds: new Set(
    String(process.env.BACKFILL_ALLOWLIST_JOB_IDS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
  // Manual holds (comma-separated Leap job IDs).
  // Default: Jane Rooney 8386085 (Bill confirm $847) + Leap test jobs that validated in dry-run
  // (Configuration Value Testing $99, Requested Testing $399/$10k, Charlotte Test).
  heldJobIds: new Set(
    String(
      process.env.HELD_JOB_IDS ||
        "8386085,8507909,8517632,8520400,8110902",
    )
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
  // Extra safety: skip customer names that look like Leap test records.
  holdTestCustomerNames: process.env.HOLD_TEST_CUSTOMER_NAMES !== "0",
};

/** True when the customer name looks like a Leap test / QA record. */
export function isTestCustomerName(name) {
  if (!config.holdTestCustomerNames) return false;
  const n = String(name || "").toLowerCase();
  if (!n.trim()) return false;
  return (
    /\btest(ing)?\b/.test(n) ||
    n.includes("configuration value") ||
    n.includes("requested testing")
  );
}
