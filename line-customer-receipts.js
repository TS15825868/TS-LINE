"use strict";
const { createHmac } = require("node:crypto");

function enabled() {
  return process.env.LINE_CUSTOMER_RECEIPTS_ENABLED === "true";
}

async function claim(kind, userId) {
  const { LINE_CUSTOMER_RECEIPT_SECRET, SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  const key = SUPABASE_SECRET_KEY || SUPABASE_SERVICE_ROLE_KEY;
  if (!LINE_CUSTOMER_RECEIPT_SECRET || !SUPABASE_URL || !key || !userId) return false;
  try {
    const url = new URL("/rest/v1/rpc/claim_line_customer_receipt", SUPABASE_URL);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const receipt = createHmac("sha256", LINE_CUSTOMER_RECEIPT_SECRET).update("line-customer-receipt:v1:" + kind + ":" + userId).digest("hex");
    const response = await fetch(url, {
      method: "POST",
      headers: { apikey: key, ...(key.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + key }), "Content-Type": "application/json" },
      body: JSON.stringify({ receipt_kind: kind, receipt_key: receipt }),
      redirect: "error",
      signal: AbortSignal.timeout(2500)
    });
    return response.ok && await response.json() === true;
  } catch {
    return false;
  }
}

module.exports = { enabled, claim };
