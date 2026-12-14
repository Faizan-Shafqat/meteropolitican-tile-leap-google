import { config } from "../config.js";
import { listSoldStageJobs } from "./leap.js";
import { processSoldJob } from "./processSoldJob.js";
import { uploadOfflineConversion } from "./googleads.js";
import { isOutsideClickWindow } from "../utils/gclidAge.js";
import { log, error } from "../utils/logger.js";

let running = false;
let timer = null;

/** jobId -> last successfully uploaded saleAmount (process memory only). */
const uploadedAmounts = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Hourly Leap recompute (no disk).
 * - pending if amount <= 0
 * - skip if no GCLID
 * - skip if click/awarded outside ~90 days
 * - skip if same amount already uploaded this process life
 * - throttle between jobs for Leap ~60 req/min
 * - ALERT logs on errors / stale pending
 */
export async function runSoldStageBackfill({ validateOnly = false } = {}) {
  if (running) {
    log("Backfill skipped: already running");
    return { skipped: true, reason: "already_running" };
  }

  running = true;
  const started = Date.now();
  const summary = {
    scanned: 0,
    uploaded: 0,
    validated: 0,
    pending: 0,
    skipped: 0,
    agedOut: 0,
    alreadyUploaded: 0,
    errors: 0,
    jobs: [],
  };

  try {
    log("Backfill starting for stage:", config.soldStageName);
    const jobs = await listSoldStageJobs({ limit: 50, maxPages: 3 });
    summary.scanned = jobs.length;

    for (const job of jobs) {
      const jobId = job.id;
      await sleep(config.backfillJobDelayMs);

      try {
        const probe = await processSoldJob(jobId, {
          probeOnly: true,
          source: "backfill-probe",
        });
        const status = probe.googleAds?.status;

        if (status === "skipped") {
          summary.skipped += 1;
          summary.jobs.push({ jobId, status: "skipped", reason: "No GCLID" });
          continue;
        }

        if (status === "pending") {
          summary.pending += 1;
          summary.jobs.push({
            jobId,
            status: "pending",
            saleAmount: probe.saleAmount,
          });
          const awarded = probe.job?.awarded_date;
          if (awarded) {
            const ageDays =
              (Date.now() - new Date(awarded).getTime()) /
              (1000 * 60 * 60 * 24);
            if (ageDays >= 2) {
              error("ALERT pending sold job older than 2 days:", {
                jobId,
                awarded,
                saleAmount: probe.saleAmount,
              });
            }
          }
          continue;
        }

        if (isOutsideClickWindow(probe.gclid, probe.job?.awarded_date, 90)) {
          summary.agedOut += 1;
          summary.jobs.push({
            jobId,
            status: "aged_out",
            reason: "Outside 90-day window",
          });
          continue;
        }

        const prev = uploadedAmounts.get(String(jobId));
        if (
          !validateOnly &&
          prev != null &&
          Number(prev) === Number(probe.saleAmount)
        ) {
          summary.alreadyUploaded += 1;
          summary.jobs.push({
            jobId,
            status: "already_uploaded",
            saleAmount: probe.saleAmount,
          });
          continue;
        }

        // Reuse Leap probe data — do not fetch the job a second time.
        let googleAds;
        try {
          googleAds = await uploadOfflineConversion({
            gclid: probe.gclid,
            saleAmount: probe.saleAmount,
            conversionDateTime: probe.conversionDateTime,
            transactionId: probe.transactionId,
            customer: probe.customer,
            validateOnly,
          });
          log("Google Ads upload result:", {
            source: "backfill",
            jobId,
            saleAmount: probe.saleAmount,
            gclid: probe.gclid,
            status: googleAds.status,
            requestId: googleAds.requestId,
          });
        } catch (googleErr) {
          googleAds = {
            status: "error",
            message: googleErr.message,
          };
          error("ALERT backfill upload error:", {
            jobId,
            message: googleErr.message,
          });
        }

        const liveStatus = googleAds?.status || "unknown";
        summary.jobs.push({
          jobId,
          status: liveStatus,
          saleAmount: probe.saleAmount,
          requestId: googleAds?.requestId || null,
        });

        if (liveStatus === "uploaded") {
          summary.uploaded += 1;
          uploadedAmounts.set(String(jobId), Number(probe.saleAmount));
        } else if (liveStatus === "validated") {
          summary.validated += 1;
          uploadedAmounts.set(String(jobId), Number(probe.saleAmount));
        } else if (liveStatus === "error") {
          summary.errors += 1;
        }
      } catch (err) {
        summary.errors += 1;
        summary.jobs.push({ jobId, status: "error", message: err.message });
        error("ALERT backfill job failed:", { jobId, message: err.message });
      }
    }

    const finished = {
      ms: Date.now() - started,
      scanned: summary.scanned,
      uploaded: summary.uploaded,
      validated: summary.validated,
      pending: summary.pending,
      skipped: summary.skipped,
      agedOut: summary.agedOut,
      alreadyUploaded: summary.alreadyUploaded,
      errors: summary.errors,
    };
    log("Backfill finished:", finished);
    if (summary.errors > 0) {
      error("ALERT backfill completed with errors:", finished);
    }
    return summary;
  } finally {
    running = false;
  }
}

export function startBackfillScheduler() {
  if (!config.backfillEnabled) {
    log("Backfill scheduler disabled (BACKFILL_ENABLED=0)");
    return;
  }

  const interval = config.backfillIntervalMs;
  log(`Backfill scheduler starting (every ${interval}ms)`);

  setTimeout(() => {
    runSoldStageBackfill().catch((err) =>
      error("ALERT initial backfill failed:", err.message),
    );
  }, 15_000);

  timer = setInterval(() => {
    runSoldStageBackfill().catch((err) =>
      error("ALERT scheduled backfill failed:", err.message),
    );
  }, interval);

  if (typeof timer.unref === "function") timer.unref();
}
