import { config } from "../config.js";
import {
  listAwardedJobsWithinDays,
  getFinancialSummary,
  extractGclid,
  extractSaleAmount,
  getJobWithCustomer,
} from "./leap.js";
import { estimateGclidAgeDays } from "../utils/gclidAge.js";
import { log, error } from "../utils/logger.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Validate-only style inventory: awarded jobs in window that have (or might have) GCLID.
 * Does not upload to Google.
 */
export async function buildAwardedGclidReport({
  withinDays = 91,
  onlyWithGclid = true,
} = {}) {
  const jobs = await listAwardedJobsWithinDays({
    withinDays,
    limit: 50,
    maxPages: 25,
  });

  const rows = [];
  log("Awarded GCLID report scanning jobs:", jobs.length);

  for (const job of jobs) {
    const jobId = job.id;
    // Slower than hourly backfill — report does 2+ Leap calls per job.
    await sleep(Math.max(config.backfillJobDelayMs, 2000));

    try {
      const held = config.heldJobIds.has(String(jobId));
      // List payload may lack nested custom fields — refetch full job.
      const full = await getJobWithCustomer(jobId);
      const gclid = extractGclid(full);
      if (onlyWithGclid && !gclid) continue;

      let saleAmount = null;
      let financialError = null;
      try {
        const financial = await getFinancialSummary(jobId);
        saleAmount = extractSaleAmount(financial);
      } catch (err) {
        financialError = err.message;
      }

      const data = full?.data || {};
      const customer = data.customer || {};
      const customerName =
        `${customer.first_name || ""} ${customer.last_name || ""}`.trim() ||
        "N/A";
      const awardedDate = data.awarded_date || job.awarded_date || null;
      const clickAgeDays = estimateGclidAgeDays(gclid);
      const stage =
        data.current_stage?.name ||
        job.current_stage?.name ||
        null;

      rows.push({
        jobId,
        jobNumber: data.number || job.number || null,
        customerName,
        stage,
        awardedDate,
        saleAmount,
        gclidPresent: Boolean(gclid),
        gclidPreview: gclid ? `${gclid.slice(0, 12)}…` : null,
        clickAgeDays:
          clickAgeDays == null ? null : Math.round(clickAgeDays * 10) / 10,
        held,
        financialError,
        transactionId: `leap-job-${jobId}`,
      });
    } catch (err) {
      error("Awarded report job failed:", { jobId, message: err.message });
      rows.push({
        jobId,
        error: err.message,
      });
    }
  }

  rows.sort((a, b) => {
    const am = a.awardedDate ? new Date(a.awardedDate).getTime() : 0;
    const bm = b.awardedDate ? new Date(b.awardedDate).getTime() : 0;
    return bm - am;
  });

  return {
    generatedAt: new Date().toISOString(),
    withinDays,
    onlyWithGclid,
    count: rows.length,
    heldJobIds: [...config.heldJobIds],
    note: "Validate-only inventory. No Google uploads. Confirm amounts with Bill before any live restatement.",
    jobs: rows,
  };
}
