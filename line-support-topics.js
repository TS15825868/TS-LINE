"use strict";

const { createHmac } = require("node:crypto");

function classify(text) {
  if (/訂單|付款|出貨進度/.test(text)) return "order_status";
  if (/配送|運費|到貨|門市取貨/.test(text)) return "delivery";
  if (/成分|規格|保存|價格|怎麼吃|怎麼喝/.test(text)) return "product_question";
  return "other";
}

async function record(eventId, text) {
  if (process.env.LINE_SUPPORT_TOPICS_ENABLED !== "true" || !eventId) return false;
  const { LINE_CUSTOMER_RECEIPT_SECRET: secret, SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  const key = SUPABASE_SECRET_KEY || SUPABASE_SERVICE_ROLE_KEY;
  if (!secret || !key || !SUPABASE_URL) return false;
  try {
    const url = new URL("/rest/v1/rpc/record_line_support_topic", SUPABASE_URL);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const digest = createHmac("sha256", secret).update("line-support-event:v1:" + eventId).digest("hex");
    const body = JSON.stringify({ topic_category: classify(text), digest });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(url, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(1500),
          headers: { apikey: key, ...(key.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + key }), "Content-Type": "application/json" },
          body
        });
        if (response.ok) return typeof await response.json() === "boolean";
        if (response.status < 500 && response.status !== 429) return false;
      } catch {}
    }
    return false;
  } catch {
    return false;
  }
}

module.exports = { record, classify };
