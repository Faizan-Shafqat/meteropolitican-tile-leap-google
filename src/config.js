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
};
