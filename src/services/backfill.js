import { config } from "../config.js";
import {
  listAwardedJobsWithinDays,
  extractGclidFromListJob,
} from "./leap.js";
import { processSoldJob } from "./processSoldJob.js";
import { uploadOfflineConversion } from "./googleads.js";
import { isOutsideClickWindow } from "../utils/gclidAge.js";
import { isWebhookBusy } from "./leapRateLimit.js";
import { log, error } from "../utils/logger.js";

let running = false;
let timer = null;

/** jobId -> last successfully uploaded/validated saleAmount (process memory). */
const uploadedAmounts = new Map();

/** jobId -> expiresAt ms — skip re-probing known no-GCLID jobs. */
const noGclidUntil = new Map();
const NO_GCLID_TTL_MS = Number(
  process.env.NO_GCLID_CACHE_HOURS || 6,
) * 60 * 60 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rememberNoGclid(jobId) {
  noGclidUntil.set(String(jobId), Date.now() + NO_GCLID_TTL_MS);
}

function isCachedNoGclid(jobId) {
  const until = noGclidUntil.get(String(jobId));
  if (!until) return false;
  if (Date.now() > until) {
    noGclidUntil.delete(String(jobId));
    return false;
  }
  return true;
}

async function waitForWebhookIdle() {
  while (isWebhookBusy()) {
    await sleep(300);
  }
}

/**
 * Hourly Leap recompute (no disk), dry-run by default.
 */
export async function runSoldStageBackfill({ validateOnly } = {}) {
  if (running) {
    log("Backfill skipped: already running");
    return { skipped: true, reason: "already_running" };
  }

  running = true;
  const started = Date.now();
  const dryRun =
    validateOnly === true ||
    (validateOnly !== false && config.backfillValidateOnly);
  const maxLive = Number(config.backfillMaxLivePerRun) || 0;
  const allowlist = config.backfillAllowlistJobIds;
  const hasAllowlist = allowlist.size > 0;
  let liveWrites = 0;

  const summary = {
    scanned: 0,
    uploaded: 0,
    validated: 0,
    pending: 0,
    skipped: 0,
    held: 0,
    agedOut: 0,
    alreadyUploaded: 0,
    cachedNoGclid: 0,
    capped: 0,
    notAllowlisted: 0,
    errors: 0,
    dryRun,
    maxLivePerRun: maxLive || null,
    allowlist: hasAllowlist ? [...allowlist] : null,
    jobs: [],
  };

  try {
    await waitForWebhookIdle();

    log("Backfill starting (awarded within 90 days, any stage):", {
      dryRun,
      heldJobIds: [...config.heldJobIds],
      maxLivePerRun: maxLive || null,
      allowlist: hasAllowlist ? [...allowlist] : null,
    });

    const jobs = await listAwardedJobsWithinDays({
      withinDays: 90,
      limit: 50,
      maxPages: 20,
    });
    summary.scanned = jobs.length;

    for (const job of jobs) {
      const jobId = job.id;
      await waitForWebhookIdle();

      try {
        if (config.heldJobIds.has(String(jobId))) {
          summary.held += 1;
          summary.jobs.push({
            jobId,
            status: "held",
            reason: "Job ID is on HELD_JOB_IDS — manual approval required",
          });
          log("Backfill held job skipped:", {
            jobId,
            jobNumber: job.number,
          });
          continue;
        }

        if (hasAllowlist && !allowlist.has(String(jobId))) {
          summary.notAllowlisted += 1;
          summary.jobs.push({
            jobId,
            status: "skipped",
            reason: "Not on BACKFILL_ALLOWLIST_JOB_IDS",
          });
          continue;
        }

        if (maxLive > 0 && liveWrites >= maxLive) {
          summary.capped += 1;
          summary.jobs.push({
            jobId,
            status: "capped",
            reason: `BACKFILL_MAX_LIVE_PER_RUN=${maxLive} reached`,
          });
          continue;
        }

        if (isCachedNoGclid(jobId)) {
          summary.cachedNoGclid += 1;
          summary.jobs.push({
            jobId,
            status: "skipped",
            reason: "Cached no GCLID",
          });
          continue;
        }

        // Cheap skip from list payload when customer fields are already present.
        const listGclid = extractGclidFromListJob(job);
        if (listGclid === null) {
          // Still need a full fetch when list omitted custom fields — processSoldJob handles that.
        }

        const probe = await processSoldJob(jobId, {
          probeOnly: true,
          source: "backfill-probe",
          jobHint: {
            number: job.number,
            first_name: job.customer?.first_name,
            last_name: job.customer?.last_name,
          },
        });
        const status = probe.googleAds?.status;
        const customerName = probe.customer
          ? `${probe.customer.first_name || ""} ${probe.customer.last_name || ""}`.trim()
          : "N/A";
        const jobNumber = probe.job?.number || job.number || "N/A";

        if (status === "skipped") {
          rememberNoGclid(jobId);
          summary.skipped += 1;
          summary.jobs.push({
            jobId,
            jobNumber,
            customerName,
            status: "skipped",
            reason: "No GCLID",
          });
          continue;
        }

        if (status === "held") {
          summary.held += 1;
          summary.jobs.push({
            jobId,
            jobNumber,
            customerName,
            status: "held",
            reason: probe.googleAds?.reason || "held",
          });
          continue;
        }

        if (status === "pending") {
          summary.pending += 1;
          summary.jobs.push({
            jobId,
            jobNumber,
            customerName,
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
                jobNumber,
                customerName,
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
            jobNumber,
            customerName,
            status: "aged_out",
            reason: "Outside 90-day window",
          });
          continue;
        }

        const prev = uploadedAmounts.get(String(jobId));
        if (
          !dryRun &&
          prev != null &&
          Number(prev) === Number(probe.saleAmount)
        ) {
          summary.alreadyUploaded += 1;
          summary.jobs.push({
            jobId,
            jobNumber,
            customerName,
            status: "already_uploaded",
            saleAmount: probe.saleAmount,
          });
          continue;
        }

        await waitForWebhookIdle();

        let googleAds;
        try {
          googleAds = await uploadOfflineConversion({
            gclid: probe.gclid,
            saleAmount: probe.saleAmount,
            conversionDateTime: probe.conversionDateTime,
            transactionId: probe.transactionId,
            customer: probe.customer,
            validateOnly: dryRun,
          });
          log("Google Ads upload result:", {
            source: "backfill",
            jobId,
            jobNumber,
            customerName,
            saleAmount: probe.saleAmount,
            gclid: probe.gclid,
            status: googleAds.status,
            dryRun,
            requestId: googleAds.requestId,
          });
        } catch (googleErr) {
          googleAds = {
            status: "error",
            message: googleErr.message,
          };
          error("ALERT backfill upload error:", {
            jobId,
            jobNumber,
            customerName,
            message: googleErr.message,
          });
        }

        const liveStatus = googleAds?.status || "unknown";
        summary.jobs.push({
          jobId,
          jobNumber,
          customerName,
          status: liveStatus,
          saleAmount: probe.saleAmount,
          requestId: googleAds?.requestId || null,
        });

        if (liveStatus === "uploaded") {
          summary.uploaded += 1;
          liveWrites += 1;
          uploadedAmounts.set(String(jobId), Number(probe.saleAmount));
        } else if (liveStatus === "validated") {
          summary.validated += 1;
          liveWrites += 1;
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
      dryRun: summary.dryRun,
      scanned: summary.scanned,
      uploaded: summary.uploaded,
      validated: summary.validated,
      pending: summary.pending,
      skipped: summary.skipped,
      held: summary.held,
      agedOut: summary.agedOut,
      alreadyUploaded: summary.alreadyUploaded,
      cachedNoGclid: summary.cachedNoGclid,
      capped: summary.capped,
      notAllowlisted: summary.notAllowlisted,
      errors: summary.errors,
      liveWrites,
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

  // Delay first run so deploy + webhook traffic settle; avoid stacking with report.
  setTimeout(() => {
    runSoldStageBackfill().catch((err) =>
      error("ALERT initial backfill failed:", err.message),
    );
  }, 60_000);

  timer = setInterval(() => {
    runSoldStageBackfill().catch((err) =>
      error("ALERT scheduled backfill failed:", err.message),
    );
  }, interval);

  if (typeof timer.unref === "function") timer.unref();
}
