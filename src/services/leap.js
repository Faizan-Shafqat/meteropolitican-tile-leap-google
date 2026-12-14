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
 * List recent jobs and keep ones currently in the sold stage.
 * Recomputes from Leap each run — no persistent queue required.
 */
export async function listSoldStageJobs({ limit = 100, maxPages = 5 } = {}) {
  const soldName = config.soldStageName;
  const matches = [];

  for (let page = 1; page <= maxPages; page += 1) {
    const qs = new URLSearchParams();
    qs.set("limit", String(limit));
    qs.set("page", String(page));
    qs.append("includes[]", "customer");
    qs.append("includes[]", "customer.custom_fields");
    qs.append("includes[]", "custom_fields");

    const payload = await leapGet(`/jobs?${qs.toString()}`);
    const rows = payload?.data || [];
    if (!rows.length) break;

    for (const job of rows) {
      const stageName =
        job?.current_stage?.name ||
        job?.stage?.name ||
        job?.current_stage_name ||
        null;
      if (stageName === soldName) {
        matches.push(job);
      }
    }

    if (rows.length < limit) break;
  }

  return matches;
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
  return saleAmount != null && !Number.isNaN(Number(saleAmount)) && Number(saleAmount) > 0;
}
