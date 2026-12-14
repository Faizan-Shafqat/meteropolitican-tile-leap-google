import { config } from "../config.js";

async function leapGet(path) {
  const url = `${config.leapBaseUrl}${path}`;

  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${config.leapApiToken}`,
      Accept: "application/json",
    },
  });

  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }

  if (!response.ok) {
    const detail = typeof data === "string" ? data : JSON.stringify(data);
    const err = new Error(
      `Leap API failed with status ${response.status}: ${detail}`,
    );
    err.status = response.status;
    err.body = data;
    throw err;
  }

  return data;
}

function asFieldList(fields) {
  if (!fields) return [];
  if (Array.isArray(fields)) return fields;
  if (Array.isArray(fields.data)) return fields.data;
  return [];
}

function cleanGclidValue(value) {
  if (value == null) return null;
  const cleaned = String(value)
    .replace(/^gclid\s+/i, "")
    .trim();
  return cleaned || null;
}

function findGclidInFields(fields) {
  const list = asFieldList(fields);
  const gclidField =
    list.find((f) => String(f.name || "").toUpperCase() === "GCLID") ||
    list.find((f) => String(f.id) === "17604");
  return cleanGclidValue(gclidField?.value);
}

function parseAwardedMs(value) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

export async function getJobWithCustomer(jobId) {
  const qs = new URLSearchParams();
  qs.append("includes[]", "customer");
  qs.append("includes[]", "customer.custom_fields");
  qs.append("includes[]", "custom_fields");
  qs.append("includes[]", "projects");
  qs.append("includes[]", "projects.custom_fields");
  return leapGet(`/jobs/${jobId}?${qs.toString()}`);
}

export async function getFinancialSummary(jobId) {
  return leapGet(`/jobs/${jobId}/financial_summary`);
}

/**
 * Jobs awarded within the last `withinDays` days, any current stage.
 * Uses awardedOnly when Leap accepts it; always filters awarded_date in code.
 */
export async function listAwardedJobsWithinDays({
  withinDays = 90,
  limit = 50,
  maxPages = 20,
} = {}) {
  const cutoff = Date.now() - withinDays * 24 * 60 * 60 * 1000;
  const matches = [];
  const seen = new Set();
  let consecutiveOldPages = 0;

  const pageDelayMs = Number(process.env.LEAP_PAGE_DELAY_MS || 1500);

  for (let page = 1; page <= maxPages; page += 1) {
    if (page > 1) {
      await new Promise((r) => setTimeout(r, pageDelayMs));
    }

    const qs = new URLSearchParams();
    qs.set("limit", String(limit));
    qs.set("page", String(page));
    // Prefer awarded jobs when the API supports it (ignored if unsupported).
    qs.set("awarded_only", "1");
    qs.append("includes[]", "customer");
    qs.append("includes[]", "customer.custom_fields");
    qs.append("includes[]", "custom_fields");

    let payload;
    try {
      payload = await leapGet(`/jobs?${qs.toString()}`);
    } catch (err) {
      if (err.status === 429) {
        const retryAfter = 20;
        await new Promise((r) => setTimeout(r, retryAfter * 1000));
        payload = await leapGet(`/jobs?${qs.toString()}`);
      } else if (err.status === 400 || err.status === 422) {
        // Some tenants reject awarded_only — retry without it.
        const qs2 = new URLSearchParams();
        qs2.set("limit", String(limit));
        qs2.set("page", String(page));
        qs2.append("includes[]", "customer");
        qs2.append("includes[]", "customer.custom_fields");
        qs2.append("includes[]", "custom_fields");
        payload = await leapGet(`/jobs?${qs2.toString()}`);
      } else {
        throw err;
      }
    }

    const rows = payload?.data || [];
    if (!rows.length) break;

    let pageHadRecentAward = false;
    for (const job of rows) {
      const id = String(job.id);
      if (seen.has(id)) continue;
      seen.add(id);

      const awardedMs = parseAwardedMs(job.awarded_date);
      if (awardedMs == null) continue;
      if (awardedMs < cutoff) continue;

      pageHadRecentAward = true;
      matches.push(job);
    }

    if (pageHadRecentAward) {
      consecutiveOldPages = 0;
    } else {
      consecutiveOldPages += 1;
      // Listing is usually newest-first; stop after a few pages with no in-window awards.
      if (consecutiveOldPages >= 3 && matches.length > 0) break;
    }

    if (rows.length < limit) break;
  }

  return matches;
}

/** @deprecated use listAwardedJobsWithinDays */
export async function listSoldStageJobs(opts) {
  return listAwardedJobsWithinDays(opts);
}

export function extractGclid(jobPayload) {
  const data = jobPayload?.data || jobPayload || {};
  const customer = data.customer?.data || data.customer || {};
  const lead = data.lead?.data || data.lead || customer.lead || {};

  const candidates = [
    findGclidInFields(customer.custom_fields),
    findGclidInFields(data.custom_fields),
    findGclidInFields(lead.custom_fields),
  ];

  const projects = asFieldList(data.projects);
  for (const project of projects) {
    candidates.push(findGclidInFields(project?.custom_fields));
  }

  return candidates.find(Boolean) || null;
}

export function extractSaleAmount(financialPayload) {
  let data = financialPayload?.data || financialPayload || {};
  if (Array.isArray(data)) {
    data = data[0] || {};
  }
  const amount =
    data.final_job_total ??
    data.total_job_price ??
    data.total_job_revenue ??
    data.total ??
    null;
  if (amount == null || amount === "") return null;
  const n = Number(amount);
  return Number.isNaN(n) ? null : n;
}

export function hasUploadableSaleAmount(saleAmount) {
  return (
    saleAmount != null &&
    !Number.isNaN(Number(saleAmount)) &&
    Number(saleAmount) > 0
  );
}
