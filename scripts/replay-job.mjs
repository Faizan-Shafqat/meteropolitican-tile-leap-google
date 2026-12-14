/**
 * One-shot job replay for validate-only / live uploads.
 * Usage:
 *   node scripts/replay-job.mjs <jobId> validate
 *   node scripts/replay-job.mjs <jobId> live
 */
import "dotenv/config";
import { processSoldJob } from "../src/services/processSoldJob.js";

const jobId = process.argv[2];
const mode = process.argv[3] || "validate";

if (!jobId) {
  console.error("Usage: node scripts/replay-job.mjs <jobId> [validate|live]");
  process.exit(1);
}

const validateOnly = mode !== "live";

const result = await processSoldJob(jobId, {
  validateOnly,
  source: "replay-script",
});

console.log(
  JSON.stringify(
    {
      mode: validateOnly ? "validateOnly" : "live",
      jobId,
      gclid: result.gclid,
      saleAmount: result.saleAmount,
      conversionDateTime: result.conversionDateTime,
      transactionId: result.transactionId,
      googleAds: {
        status: result.googleAds?.status,
        reason: result.googleAds?.reason,
        requestId: result.googleAds?.requestId,
        response: result.googleAds?.response ?? null,
        error: result.googleAds?.message || null,
      },
      ok: result.ok,
    },
    null,
    2,
  ),
);
