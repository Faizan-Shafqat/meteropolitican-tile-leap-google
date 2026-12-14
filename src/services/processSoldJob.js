import {
  getJobWithCustomer,
  getFinancialSummary,
  extractGclid,
  extractSaleAmount,
  hasUploadableSaleAmount,
} from "./leap.js";
import { uploadOfflineConversion } from "./googleads.js";
import { toConversionTimestamp } from "../utils/time.js";
import { config, isTestCustomerName } from "../config.js";
import { log, error } from "../utils/logger.js";

/**
 * Shared sold-job handler for webhook + backfill.
 * Never uploads when GCLID is missing or sale amount is 0/null.
 * Financial summary is fetched only when a GCLID is present.
 */
export async function processSoldJob(
  jobId,
  {
    validateOnly = false,
    probeOnly = false,
    source = "webhook",
    jobHint = null,
  } = {},
) {
  if (config.heldJobIds.has(String(jobId))) {
    log("Google Ads upload result:", {
      source,
      jobId,
      status: "held",
      reason: "Job ID is on HELD_JOB_IDS — manual approval required",
    });
    return {
      ok: true,
      gclid: null,
      saleAmount: null,
      conversionDateTime: null,
      transactionId: `leap-job-${jobId}`,
      jobPayload: null,
      financialPayload: null,
      financialError: null,
      googleAds: {
        status: "held",
        reason: "Job ID is on HELD_JOB_IDS — manual approval required",
      },
      job: { id: jobId },
      customer: null,
    };
  }

  const jobPayload = await getJobWithCustomer(jobId);
  const gclid = extractGclid(jobPayload);

  const customer = jobPayload?.data?.customer || null;
  const awardedDate = jobPayload?.data?.awarded_date ?? null;
  const conversionDateTime = toConversionTimestamp(
    awardedDate,
    config.googleAdsTimezone,
  );
  const customerName = customer
    ? `${customer.first_name || ""} ${customer.last_name || ""}`.trim()
    : jobHint
      ? `${jobHint.first_name || ""} ${jobHint.last_name || ""}`.trim() || "N/A"
      : "N/A";
  const jobNumber = jobPayload?.data?.number || jobHint?.number || "N/A";
  const transactionId = `leap-job-${jobId}`;

  const baseLog = {
    source,
    jobId,
    jobNumber,
    customerName,
    gclid,
    conversionDateTime,
    transactionId,
  };

  if (isTestCustomerName(customerName)) {
    const result = {
      status: "held",
      reason: "Test/QA customer name — blocked from Google Ads",
    };
    log("Google Ads upload result:", {
      ...baseLog,
      saleAmount: null,
      status: result.status,
      reason: result.reason,
    });
    return {
      ok: true,
      gclid,
      saleAmount: null,
      conversionDateTime,
      transactionId,
      jobPayload,
      financialPayload: null,
      financialError: null,
      googleAds: result,
      job: summarizeJob(jobPayload, jobId, awardedDate),
      customer: summarizeCustomer(customer),
    };
  }

  if (!gclid) {
    const result = { status: "skipped", reason: "No GCLID" };
    log("Google Ads upload result:", {
      ...baseLog,
      saleAmount: null,
      status: result.status,
      reason: result.reason,
    });
    return {
      ok: true,
      gclid,
      saleAmount: null,
      conversionDateTime,
      transactionId,
      jobPayload,
      financialPayload: null,
      financialError: null,
      googleAds: result,
      job: summarizeJob(jobPayload, jobId, awardedDate),
      customer: summarizeCustomer(customer),
    };
  }

  // Only hit financial_summary when we have a GCLID (saves Leap quota).
  let financialPayload = null;
  let saleAmount = null;
  let financialError = null;
  try {
    financialPayload = await getFinancialSummary(jobId);
    saleAmount = extractSaleAmount(financialPayload);
  } catch (finErr) {
    financialError = {
      message: finErr.message,
      status: finErr.status ?? null,
      body: finErr.body ?? null,
    };
  }

  baseLog.saleAmount = saleAmount;

  if (!hasUploadableSaleAmount(saleAmount)) {
    const result = {
      status: "pending",
      reason: "Sale amount is 0 or missing — will retry on backfill",
    };
    log("Google Ads upload result:", {
      ...baseLog,
      status: result.status,
      reason: result.reason,
    });
    return {
      ok: true,
      gclid,
      saleAmount,
      conversionDateTime,
      transactionId,
      jobPayload,
      financialPayload,
      financialError,
      googleAds: result,
      job: summarizeJob(jobPayload, jobId, awardedDate),
      customer: summarizeCustomer(customer),
    };
  }

  if (probeOnly) {
    return {
      ok: true,
      gclid,
      saleAmount,
      conversionDateTime,
      transactionId,
      jobPayload,
      financialPayload,
      financialError,
      googleAds: { status: "ready", reason: "Probe only — Google not called" },
      job: summarizeJob(jobPayload, jobId, awardedDate),
      customer: summarizeCustomer(customer),
    };
  }

  let googleAds = null;
  try {
    googleAds = await uploadOfflineConversion({
      gclid,
      saleAmount,
      conversionDateTime,
      transactionId,
      customer,
      validateOnly,
    });
    log("Google Ads upload result:", {
      ...baseLog,
      status: googleAds.status,
      requestId: googleAds.requestId,
    });
  } catch (googleErr) {
    error("Google Ads upload failed:", {
      message: googleErr.message,
      status: googleErr.status,
      body: googleErr.body,
    });
    googleAds = {
      status: "error",
      message: googleErr.message,
      statusCode: googleErr.status ?? null,
      body: googleErr.body ?? null,
      requestBody: googleErr.requestBody ?? null,
    };
  }

  return {
    ok: googleAds.status !== "error",
    gclid,
    saleAmount,
    conversionDateTime,
    transactionId,
    jobPayload,
    financialPayload,
    financialError,
    googleAds,
    job: summarizeJob(jobPayload, jobId, awardedDate),
    customer: summarizeCustomer(customer),
  };
}

function summarizeJob(jobPayload, jobId, awardedDate) {
  return {
    id: jobPayload?.data?.id ?? jobId,
    number: jobPayload?.data?.number ?? null,
    name: jobPayload?.data?.name ?? null,
    awarded_date: awardedDate,
    current_stage: jobPayload?.data?.current_stage ?? null,
  };
}

function summarizeCustomer(customer) {
  if (!customer) return null;
  return {
    id: customer.id ?? customer?.data?.id ?? null,
    first_name: customer.first_name ?? customer?.data?.first_name ?? null,
    last_name: customer.last_name ?? customer?.data?.last_name ?? null,
    email: customer.email ?? customer?.data?.email ?? null,
    custom_fields:
      customer.custom_fields ?? customer?.data?.custom_fields ?? null,
  };
}
