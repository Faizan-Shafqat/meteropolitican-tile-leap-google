import { config } from "../config.js";
import { listSoldStageJobs } from "./leap.js";
import { processSoldJob } from "./processSoldJob.js";
import { log, error } from "../utils/logger.js";

let running = false;
let timer = null;

/**
 * Nightly/hourly recompute from Leap (no disk).
 * Uploads only when GCLID + amount > 0. Same transactionId restates value if already uploaded.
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
    errors: 0,
    jobs: [],
  };

  try {
    log("Backfill starting for stage:", config.soldStageName);
    const jobs = await listSoldStageJobs({ limit: 100, maxPages: 5 });
    summary.scanned = jobs.length;

    for (const job of jobs) {
      const jobId = job.id;
      try {
        const result = await processSoldJob(jobId, {
          validateOnly,
          source: "backfill",
        });
        const status = result.googleAds?.status || "unknown";
        summary.jobs.push({
          jobId,
          status,
          saleAmount: result.saleAmount,
          gclid: Boolean(result.gclid),
          requestId: result.googleAds?.requestId || null,
        });

        if (status === "uploaded") summary.uploaded += 1;
        else if (status === "validated") summary.validated += 1;
        else if (status === "pending") summary.pending += 1;
        else if (status === "skipped") summary.skipped += 1;
        else if (status === "error") summary.errors += 1;

        if (status === "pending") {
          const awarded = result.job?.awarded_date;
          if (awarded) {
            const ageMs = Date.now() - new Date(awarded).getTime();
            const ageDays = ageMs / (1000 * 60 * 60 * 24);
            if (ageDays >= 2) {
              error("Pending sold job older than 2 days:", {
                jobId,
                awarded,
                saleAmount: result.saleAmount,
                hasGclid: Boolean(result.gclid),
              });
            }
          }
        }
      } catch (err) {
        summary.errors += 1;
        summary.jobs.push({
          jobId,
          status: "error",
          message: err.message,
        });
        error("Backfill job failed:", { jobId, message: err.message });
      }
    }

    log("Backfill finished:", {
      ms: Date.now() - started,
      scanned: summary.scanned,
      uploaded: summary.uploaded,
      validated: summary.validated,
      pending: summary.pending,
      skipped: summary.skipped,
      errors: summary.errors,
    });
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

  // First run shortly after boot so redeploys catch pending jobs.
  setTimeout(() => {
    runSoldStageBackfill().catch((err) =>
      error("Initial backfill failed:", err.message),
    );
  }, 15_000);

  timer = setInterval(() => {
    runSoldStageBackfill().catch((err) =>
      error("Scheduled backfill failed:", err.message),
    );
  }, interval);

  if (typeof timer.unref === "function") timer.unref();
}
