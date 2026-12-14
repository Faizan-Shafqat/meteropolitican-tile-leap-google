import { Router } from "express";
import { config } from "../config.js";
import { processSoldJob } from "../services/processSoldJob.js";
import {
  beginWebhookWork,
  endWebhookWork,
} from "../services/leapRateLimit.js";
import { log, error } from "../utils/logger.js";

const router = Router();

function isSoldStageChange(event) {
  return (
    event?.action === "jobs" &&
    event?.operation === "stage_change" &&
    event?.stage_moved_to?.name === config.soldStageName
  );
}

router.post("/", async (req, res) => {
  const secret = req.query.key || req.headers["x-webhook-secret"];

  if (!config.webhookSecret || secret !== config.webhookSecret) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (!config.leapApiToken) {
    return res.status(500).json({
      error: "LEAP_API_TOKEN is not set on this server",
    });
  }

  const events = Array.isArray(req.body) ? req.body : [req.body];
  const results = [];
  const validateOnly = req.query.validateOnly === "1";

  beginWebhookWork();
  try {
  for (const event of events) {
    const base = {
      action: event?.action,
      operation: event?.operation,
      jobId: event?.id ?? null,
      stage: event?.stage_moved_to?.name ?? null,
      webhookEvent: event,
    };

    if (!isSoldStageChange(event)) {
      results.push({
        ...base,
        skipped: true,
        reason: `Not a sold stage change (expected "${config.soldStageName}")`,
      });
      continue;
    }

    const jobId = event.id;
    log("Sold stage detected. Fetching job:", jobId);

    try {
      const processed = await processSoldJob(jobId, {
        validateOnly,
        source: "webhook",
      });
      results.push({
        ...base,
        skipped: false,
        ok: processed.ok,
        gclid: processed.gclid,
        saleAmount: processed.saleAmount,
        conversionDateTime: processed.conversionDateTime,
        transactionId: processed.transactionId,
        job: processed.job,
        customer: processed.customer,
        financialError: processed.financialError,
        googleAds: processed.googleAds,
      });
    } catch (err) {
      error("Failed processing event:", {
        message: err.message,
        status: err.status,
        body: err.body,
      });
      results.push({
        ...base,
        skipped: false,
        ok: false,
        error: {
          message: err.message,
          status: err.status ?? null,
          body: err.body ?? null,
        },
      });
    }
  }

  return res.status(200).json({
    received: true,
    tokenPresent: Boolean(config.leapApiToken),
    tokenLength: config.leapApiToken.length,
    soldStageName: config.soldStageName,
    results,
  });
  } finally {
    endWebhookWork();
  }
});

export default router;
