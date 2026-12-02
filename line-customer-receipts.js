"use strict";
const { createHmac, randomUUID } = require("node:crypto");

function enabled() {
  return process.env.LINE_CUSTOMER_RECEIPTS_ENABLED === "true";
}

async function requestClaim(kind, userId) {
  const { LINE_CUSTOMER_RECEIPT_SECRET, SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  const key = SUPABASE_SECRET_KEY || SUPABASE_SERVICE_ROLE_KEY;
  if (!LINE_CUSTOMER_RECEIPT_SECRET || !SUPABASE_URL || !key || !userId) return null;
  try {
    const url = new URL("/rest/v1/rpc/claim_line_customer_receipt", SUPABASE_URL);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const receipt = createHmac("sha256", LINE_CUSTOMER_RECEIPT_SECRET).update("line-customer-receipt:v1:" + kind + ":" + userId).digest("hex");
    const response = await fetch(url, {
      method: "POST",
      headers: { apikey: key, ...(key.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + key }), "Content-Type": "application/json" },
      body: JSON.stringify({ receipt_kind: kind, receipt_key: receipt }),
      redirect: "error",
      signal: AbortSignal.timeout(2500)
    });
    if (!response.ok) return null;
    const result = await response.json();
    return typeof result === "boolean" ? result : null;
  } catch {
    return null;
  }
}

async function claim(kind, userId) {
  return await requestClaim(kind, userId) === true;
}

// One synthetic probe per process when explicitly enabled. It never calls LINE.
const probeRun = process.env.LINE_CUSTOMER_RECEIPT_PROBE_RUN;
if (probeRun && /^[a-z0-9-]{8,48}$/.test(probeRun)) {
  const { LINE_CUSTOMER_RECEIPT_SECRET, SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  const configured = {
    digestSecret: Boolean(LINE_CUSTOMER_RECEIPT_SECRET),
    supabaseUrl: Boolean(SUPABASE_URL),
    supabaseCredential: Boolean(SUPABASE_SECRET_KEY || SUPABASE_SERVICE_ROLE_KEY)
  };
  void (async () => {
    const synthetic = "probe:" + probeRun;
    const observedBefore = await requestClaim("welcome", synthetic);
    const result = await Promise.all([
      requestClaim("human_wait", synthetic + ":" + randomUUID()).then(value => value === true),
      requestClaim("welcome", synthetic)
    ]);
    const parallelKey = synthetic + ":" + randomUUID();
    const parallel = await Promise.all(Array.from({ length: 3 }, () => requestClaim("welcome", parallelKey)));
    const passed = typeof observedBefore === "boolean" && result[0] && result[1] === false &&
      parallel.filter(value => value === true).length === 1 && parallel.filter(value => value === false).length === 2;
    console.info("[XJW_LINE_RECEIPT_PROBE]", JSON.stringify({
      configured, passed, persistedAcrossBoot: passed && observedBefore === false, enabled: enabled()
    }));
  })().catch(() => console.info("[XJW_LINE_RECEIPT_PROBE] failed"));
}

module.exports = { enabled, claim };
