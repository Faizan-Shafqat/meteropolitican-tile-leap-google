/**
 * Best-effort click age from a GCLID. Returns days since click, or null if unknown.
 * GCLID protobuf often starts with tag1 varint timestamp (seconds or microseconds).
 */
export function estimateGclidAgeDays(gclid) {
  if (!gclid || typeof gclid !== "string") return null;
  try {
    const normalized = gclid.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
    const buf = Buffer.from(normalized + pad, "base64");
    if (buf.length < 2 || buf[0] !== 0x08) return null;

    let pos = 1;
    let res = 0n;
    let shift = 0n;
    while (pos < buf.length) {
      const b = BigInt(buf[pos++]);
      res |= (b & 0x7fn) << shift;
      shift += 7n;
      if ((b & 0x80n) === 0n) break;
    }

    const asSeconds = Number(res);
    const asMicros = Number(res / 1000000n);
    const now = Date.now();
    const candidates = [asSeconds * 1000, asMicros * 1000].filter((ms) => {
      const age = now - ms;
      // Plausible click window: last 2 years, not in the future
      return age >= 0 && age < 1000 * 60 * 60 * 24 * 730;
    });
    if (!candidates.length) return null;
    // Prefer the younger plausible decode (closer to now)
    const best = Math.max(...candidates);
    return (now - best) / (1000 * 60 * 60 * 24);
  } catch {
    return null;
  }
}

export function isOutsideClickWindow(gclid, awardedDate, maxDays = 90) {
  const fromGclid = estimateGclidAgeDays(gclid);
  if (fromGclid != null) return fromGclid > maxDays;

  if (awardedDate) {
    const awardedMs = new Date(awardedDate).getTime();
    if (!Number.isNaN(awardedMs)) {
      const ageDays = (Date.now() - awardedMs) / (1000 * 60 * 60 * 24);
      // If sold more than 90 days ago, click is certainly out of window.
      return ageDays > maxDays;
    }
  }
  return false;
}
