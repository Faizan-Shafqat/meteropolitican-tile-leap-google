/**
 * Format a Leap awarded_date (often timezone-less) into an RFC3339 timestamp
 * using the Google Ads account timezone offset for that calendar day.
 */
export function toConversionTimestamp(value, timeZone = "America/New_York") {
  const fallback = () =>
    new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  if (!value) return fallback();

  const raw = String(value).trim();
  // Already has an explicit offset or Z
  if (/[zZ]|[+-]\d{2}:\d{2}$/.test(raw)) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().replace(/\.\d{3}Z$/, "Z");
    }
  }

  const datePart = raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return fallback();
    return d.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  // Noon local avoids DST edge cases at midnight.
  const localNoon = `${datePart}T12:00:00`;
  try {
    const offset = getOffsetMinutes(datePart, timeZone);
    const sign = offset <= 0 ? "+" : "-";
    const abs = Math.abs(offset);
    const hh = String(Math.floor(abs / 60)).padStart(2, "0");
    const mm = String(abs % 60).padStart(2, "0");
    const withOffset = `${localNoon}${sign}${hh}:${mm}`;
    const d = new Date(withOffset);
    if (Number.isNaN(d.getTime())) return fallback();
    return d.toISOString().replace(/\.\d{3}Z$/, "Z");
  } catch {
    return fallback();
  }
}

function getOffsetMinutes(datePart, timeZone) {
  // Positive = behind UTC (e.g. America/New_York EST = 300).
  const probe = new Date(`${datePart}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "shortOffset",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(probe);
  const tzName = parts.find((p) => p.type === "timeZoneName")?.value || "GMT";
  const match = tzName.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/i);
  if (!match) {
    // Fallback EST/EDT style names
    if (/^EDT$/i.test(tzName)) return 240;
    if (/^EST$/i.test(tzName)) return 300;
    return 300;
  }
  const sign = match[1] === "-" ? 1 : -1;
  const hours = Number(match[2] || 0);
  const mins = Number(match[3] || 0);
  return sign * (hours * 60 + mins);
}
