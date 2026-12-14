import crypto from "crypto";
import { GoogleAuth } from "google-auth-library";
import { config } from "../config.js";
import { hasUploadableSaleAmount } from "./leap.js";

const INGEST_URL = "https://datamanager.googleapis.com/v1/events:ingest";

export function normalizeEmail(email) {
  if (!email || typeof email !== "string") return null;
  let trimmed = email.trim().toLowerCase();
  const [localPart, domain] = trimmed.split("@");
  if (!domain) return null;
  let local = localPart;
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replace(/\./g, "").split("+")[0];
  }
  return crypto.createHash("sha256").update(`${local}@${domain}`).digest("hex");
}

export function normalizePhone(phone) {
  if (!phone || typeof phone !== "string") return null;
  const digits = phone.replace(/\D/g, "");
  if (!digits) return null;
  const e164 =
    digits.length === 10
      ? `+1${digits}`
      : digits.startsWith("1")
        ? `+${digits}`
        : `+1${digits}`;
  return crypto.createHash("sha256").update(e164).digest("hex");
}

function assertGoogleConfig() {
  const missing = [];
  if (!config.googleServiceAccountBase64) missing.push("GOOGLE_SERVICE_ACCOUNT_BASE64");
  if (!config.googleAdsCustomerId) missing.push("GOOGLE_ADS_CUSTOMER_ID");
  if (!config.googleConversionActionId) {
    missing.push("GOOGLE_CONVERSION_ACTION_ID");
  }
  if (missing.length) {
    const err = new Error(`Missing Google env: ${missing.join(", ")}`);
    err.status = 500;
    throw err;
  }
}

async function getAccessToken() {
  assertGoogleConfig();
  const keyFileJson = JSON.parse(
    Buffer.from(config.googleServiceAccountBase64, "base64").toString("utf-8"),
  );
  const auth = new GoogleAuth({
    credentials: keyFileJson,
    scopes: ["https://www.googleapis.com/auth/datamanager"],
  });
  const token = await auth.getAccessToken();
  if (!token) {
    const err = new Error("Failed to get access token from Service Account");
    err.status = 401;
    throw err;
  }
  return token;
}

/**
 * Upload one offline conversion via Data Manager API.
 * Same transactionId + updated conversionValue = value restatement (adjustment).
 */
export async function uploadOfflineConversion({
  gclid,
  saleAmount,
  conversionDateTime,
  transactionId,
  customer,
  validateOnly = false,
}) {
  if (!gclid) {
    return { status: "skipped", reason: "No GCLID" };
  }

  if (!hasUploadableSaleAmount(saleAmount)) {
    return {
      status: "pending",
      reason: "Sale amount is 0 or missing",
    };
  }

  const accessToken = await getAccessToken();

  const event = {
    adIdentifiers: { gclid },
    eventTimestamp:
      conversionDateTime || new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    eventSource: config.googleEventSource,
    currency: config.googleCurrency,
    conversionValue: Number(saleAmount),
  };

  if (transactionId != null) {
    event.transactionId = String(transactionId);
  }

  const userIdentifiers = [];
  if (customer?.email) {
    const hashedEmail = normalizeEmail(customer.email);
    if (hashedEmail) userIdentifiers.push({ emailAddress: hashedEmail });
  }
  const phone =
    customer?.phones?.data?.[0]?.number ||
    customer?.phone ||
    customer?.cell_phone;
  if (phone) {
    const hashedPhone = normalizePhone(String(phone));
    if (hashedPhone) userIdentifiers.push({ phoneNumber: hashedPhone });
  }
  if (userIdentifiers.length > 0) {
    event.userData = { userIdentifiers };
  }

  const body = {
    destinations: [
      {
        operatingAccount: {
          accountType: "GOOGLE_ADS",
          accountId: config.googleAdsCustomerId,
        },
        loginAccount: {
          accountType: "GOOGLE_ADS",
          accountId: config.googleAdsCustomerId,
        },
        productDestinationId: config.googleConversionActionId,
      },
    ],
    events: [event],
    validateOnly: Boolean(validateOnly),
  };

  if (userIdentifiers.length > 0) {
    body.encoding = "HEX";
  }

  const response = await fetch(INGEST_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }

  if (!response.ok) {
    const err = new Error(
      `Data Manager API failed with status ${response.status}: ${
        typeof data === "string" ? data : JSON.stringify(data)
      }`,
    );
    err.status = response.status;
    err.body = data;
    err.requestBody = body;
    throw err;
  }

  return {
    status: validateOnly ? "validated" : "uploaded",
    request: body,
    response: data,
    requestId: data?.requestId || null,
  };
}
