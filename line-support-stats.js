"use strict";
const { createHmac, timingSafeEqual } = require("node:crypto");
const path = "/internal/erp/line-support-topics";

async function readSupportStats(req, res, fetcher = fetch) {
  const secret = process.env.LINE_SUPPORT_BRIDGE_SECRET;
  res.set("Cache-Control", "no-store");
  if (!secret || secret.length < 32) return res.sendStatus(503);
  const timestamp = req.get("x-xjw-timestamp") || "";
  const nonce = req.get("x-xjw-nonce") || "";
  const signature = req.get("x-xjw-signature") || "";
  if (req.originalUrl !== path || !/^\d{10}$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 60 ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(nonce) ||
      !/^[0-9a-f]{64}$/.test(signature)) return res.sendStatus(401);
  const expected = createHmac("sha256", secret).update(["v1", "GET", path, timestamp, nonce].join("\n")).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return res.sendStatus(401);

  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    if (!key) return res.sendStatus(503);
    const base = new URL(process.env.SUPABASE_URL);
    if (base.protocol !== "https:" || !/^[a-z0-9]+\.supabase\.co$/.test(base.hostname) ||
        base.port || base.username || base.password) return res.sendStatus(503);
    const headers = { apikey: key, ...(key.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + key }) };
    const claim = await fetcher(new URL("/rest/v1/rpc/claim_line_support_read_nonce", base), {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ request_nonce: nonce, request_time: Number(timestamp) }),
      redirect: "error", signal: AbortSignal.timeout(2500)
    });
    if (!claim.ok) return res.sendStatus(503);
    if (await claim.json() !== true) return res.sendStatus(409);
    const endpoint = new URL("/rest/v1/line_support_topics", base);
    endpoint.search = new URLSearchParams({
      select: "category,occurrences,last_seen,review_state",
      order: "last_seen.desc,category.asc", limit: "100"
    });
    const result = await fetcher(endpoint, { headers, redirect: "error", signal: AbortSignal.timeout(2500) });
    if (!result.ok) return res.sendStatus(503);
    const rows = await result.json();
    if (!Array.isArray(rows)) return res.sendStatus(503);
    return res.json({ topics: rows.map(({ category, occurrences, last_seen, review_state }) =>
      ({ category, occurrences, last_seen, review_state })) });
  } catch {
    return res.sendStatus(503);
  }
}

module.exports = { path, readSupportStats };
