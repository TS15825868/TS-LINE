"use strict";

// Always install the LINE image safety layer, even when Render overrides npm start.
require("./line-image-safety");

/**
 * 仙加味 LINE OA Bot v401.5
 * 單一正式主程式：產品、價格、購物車、結帳、品牌故事、古籍資料與健康問題轉介。
 * LINE 憑證僅從部署環境變數讀取；CRM 可由環境變數覆蓋預設網址。
 */

const line = require("@line/bot-sdk");
const express = require("express");
const fs = require("fs");
const path = require("path");
const { isSensitiveHealthQuestion, isExplicitDoctorReferralRequest, isEmergencyHealthQuestion, isFoodAdverseQuestion, isFoodQualityQuestion } = require("./medical-referral-policy");
const { websiteUsageReply } = require("./line-website-usage-guide");
const { hasUnavailableCombo } = require("./line-order-cart");
const ownerAlert = require("./line-owner-alert-runtime");
const customerReceipts = require("./line-customer-receipts");
const supportTopics = require("./line-support-topics");
const supportStats = require("./line-support-stats");
const storeLocationPolicy = require("./line-store-location-policy");
const { withLineLoadingIndicator } = require("./line-chat-loading");
const { matchApprovedFaq } = require("./line-approved-faq-runtime");

const VERSION = "v401.9";
const SITE_URL = "https://ts15825868.github.io/xianjiawei/";
const DRINK_ORDER_NOTICE = "龜鹿飲30cc與180cc為接單後安排製作；訂單資料與付款方式確認後，製作加工約需5～7個工作天，完成後才安排出貨，物流配送時間另計。";
const READY_STOCK_ORDER_NOTICE = "本產品為預先製作備貨商品；訂單資料與付款方式確認後，依現貨狀況安排出貨，物流配送時間另計。";
const PUBLIC_BRAND_INTRO = "仙加味，源自1978年台北萬華，延續四代家族工藝與漢方飲食文化。以龜鹿系列及漢方食品，讓傳統補養融入現代日常。";
const MIXED_ORDER_NOTICE = "龜鹿飲30cc與180cc為接單後安排製作，約需5～7個工作天；龜鹿膏與鹿茸粉依現貨狀況安排。物流配送時間另計。";
const CRM_URL = process.env.CRM_URL || "https://script.google.com/macros/s/AKfycbwAFBxeROd2ZYGJ_h0O7_H2MMxptOMoj3EXIErZpbKuTYFOzOVwQkrk8X1MoxapkHVGSA/exec";
const CRM_TIMEOUT_MS = Number(process.env.CRM_TIMEOUT_MS || 8000);
const STATE_TTL_MS = Number(process.env.STATE_TTL_MS || 24 * 60 * 60 * 1000);
const STATE_CLEANUP_INTERVAL_MS = Number(process.env.STATE_CLEANUP_INTERVAL_MS || 60 * 60 * 1000);
const MAX_STATE_ENTRIES = Number(process.env.MAX_STATE_ENTRIES || 10000);

const config = {
  channelAccessToken: process.env.CHANNEL_ACCESS_TOKEN || "",
  channelSecret: process.env.CHANNEL_SECRET || "",
};

const app = express();
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "");
const MASCOT_VERSION = "401.7-20260801-issue146";
// LINE fetches images independently from the webhook. Use GitHub's CDN instead of
// the sleeping Render instance so image cards appear faster and cache busting is reliable.
const mascotAssetUrl = (name) =>
  `https://raw.githubusercontent.com/TS15825868/TS-LINE/main/public/mascot/${name}.jpg?v=${MASCOT_VERSION}`;
app.use("/mascot", express.static(path.join(__dirname, "public", "mascot"), {
  maxAge: "1h",
  immutable: false,
  etag: true,
}));
const client = config.channelAccessToken
  ? new line.messagingApi.MessagingApiClient({ channelAccessToken: config.channelAccessToken })
  : null;
let lastWebhookAt = "";
let lastReplySuccessAt = "";
let lastReplyError = "";
// Public health data must never expose customer text, SDK errors or tokens.
let lastCustomerProcessingMs = null;
let lastEventToLineAckApproxMs = null;
let lastCustomerEventProcessedAt = "";
let lastCustomerResponseAccepted = false;
const replyObservation = require("./line-customer-reply-observation").createCustomerReplyObservation();
let slowCustomerEventCount = 0;
const states = new Map();
const processedWebhookEvents = new Map();
const processingWebhookEvents = new Set();
// LINE may redeliver the same webhookEventId/replyToken. Reply tokens are
// single-use and redelivered tokens may only be valid for 20 minutes from
// the original event. Keep a local dedup guard longer than that window.
const WEBHOOK_EVENT_TTL_MS = 30 * 60 * 1000;

function cleanupWebhookEventCache(now = Date.now()) {
  for (const [key, createdAt] of processedWebhookEvents) {
    if (now - createdAt > WEBHOOK_EVENT_TTL_MS) processedWebhookEvents.delete(key);
  }
}

function beginWebhookEvent(event) {
  const id = String(event?.webhookEventId || "");
  cleanupWebhookEventCache();
  if (!id) return true;
  if (processedWebhookEvents.has(id) || processingWebhookEvents.has(id)) return false;
  processingWebhookEvents.add(id);
  return true;
}

function finishWebhookEvent(event, _success) {
  const id = String(event?.webhookEventId || "");
  if (!id) return;
  processingWebhookEvents.delete(id);
  // The LINE platform may redeliver an event after we have already attempted
  // an external reply/manager push/CRM write. A timeout or absent ACK does
  // not prove the side effect was rejected. Never replay that same event in
  // this process; the customer can send a NEW message to retry safely.
  processedWebhookEvents.set(id, Date.now());
}
const DATA = loadData();
const PARTNER_CAROUSEL_DATA = require("./line-partner-public-carousel.json");
const PARTNER_CAROUSEL_VERSION = PARTNER_CAROUSEL_DATA.version;
const PARTNER_SOUP_BLOCK_IDS = new Set(["royalherb-erzhenbao-64", "uboss-sizhenbao"]);
const PARTNER_SOUP_BLOCK_SOURCE = "仙加味精選的原廠膏湯塊。";

const publicCatalog = require("./line-public-catalog-runtime");
const danshenMenu = require("./line-danshen-flavor-menu");

// LINE replies use approved in-memory facts. Website refresh remains
// single-flight with an independent 8.5s timeout, never a customer delay.
function schedulePublicCatalogRefresh() {
  void publicCatalog.refresh().catch(() => {
    console.warn("[XJW_LINE_CATALOG_REFRESH] Approved snapshot retained");
  });
}
const partnerRetailAuthority = require("./line-partner-retail-authority.json");
function partnerRetail(product) {
  const approved = partnerRetailAuthority.products?.[product.id];
  return approved?.confirmed === true && Number.isFinite(Number(approved.price)) && Number(approved.price) > 0 ? approved : null;
}

function validateData(data) {
  if (!data || typeof data !== "object") throw new Error("data.json 必須是 JSON 物件");
  if (!Array.isArray(data.products) || !data.products.length) throw new Error("data.json 缺少 products");
  for (const product of data.products) {
    for (const field of ["id", "name", "unit", "image", "usage", "ingredients"]) {
      if (product[field] === undefined || product[field] === null || product[field] === "") {
        throw new Error((product.id || "unknown") + " 缺少 " + field);
      }
    }
  }
  return data;
}

function loadData() {
  const file = path.join(__dirname, "data.json");
  try {
    const data = validateData(JSON.parse(fs.readFileSync(file, "utf8")));
    data.siteUrl = data.siteUrl || SITE_URL;
    data.products = data.products.map((product) => ({
      ...product,
      displayName: product.displayName || product.name,
      spec: product.spec || product.size || "",
      offers: product.offers || [],
      orderStatus: "開放下單",
      shippingNotice: "實際庫存與出貨時間由客服確認。",
    }));
    return data;
  } catch (error) {
    console.error("data.json 載入失敗：" + error.message);
    throw error;
  }
}

function money(value) {
  return `$${Number(value || 0).toLocaleString("zh-TW")}`;
}

function productSpecText(product){const spec=String(product?.spec||product?.size||product?.specification||"").trim();const detail=String(product?.detailUnitApprox||"").trim();if(!detail||spec.includes(detail))return spec;return `${spec}，${detail}`;}

function absoluteUrl(asset = "") {
  if (/^https?:\/\//i.test(asset)) return encodeURI(asset);
  return encodeURI(`${DATA.siteUrl.replace(/\/?$/, "/")}${String(asset).replace(/^\/+/, "")}`);
}

function getProduct(id) {
  return DATA.products.find((product) => product.id === id) || null;
}

function orderNoticeForProduct(product) {
  if (!product) return MIXED_ORDER_NOTICE;
  if (String(product.fulfillmentNotice || "").trim()) return String(product.fulfillmentNotice).trim();
  return product.fulfillmentType === "made-to-order-drink" || product.readyStock === false
    ? DRINK_ORDER_NOTICE
    : READY_STOCK_ORDER_NOTICE;
}

function orderNoticeForCombo(combo) {
  const products = (combo?.products || []).map((item) => getProduct(item.productId)).filter(Boolean);
  if (!products.length) return "此組合的商品明細需由客服確認，實際出貨及配送時間依確認內容安排。";
  const hasDrink = products.some((product) => product.fulfillmentType === "made-to-order-drink" || product.readyStock === false);
  const hasReady = products.some((product) => product.fulfillmentType !== "made-to-order-drink" && product.readyStock !== false);
  if (hasDrink && hasReady) return MIXED_ORDER_NOTICE;
  return hasDrink ? DRINK_ORDER_NOTICE : READY_STOCK_ORDER_NOTICE;
}

function orderNoticeForCart(cart = []) {
  if (!cart.length) return MIXED_ORDER_NOTICE;
  if (cart.some((item) => item.trial)) return String(DATA.trialCampaign?.fulfillmentRule || DRINK_ORDER_NOTICE);
  const products = [];
  for (const item of cart) {
    if (Number.isInteger(item.comboIndex)) {
      const combo = getCombo(item.comboIndex);
      for (const component of combo?.products || []) {
        const product = getProduct(component.productId);
        if (product) products.push(product);
      }
    } else {
      const product = getProduct(item.id);
      if (product) products.push(product);
    }
  }
  if (!products.length) return cart.some(item => item.partner) ? "其他商品依庫存安排，出貨與配送由客服確認。" : MIXED_ORDER_NOTICE;
  const hasDrink = products.some((product) => product.fulfillmentType === "made-to-order-drink" || product.readyStock === false);
  const hasReady = products.some((product) => product.fulfillmentType !== "made-to-order-drink" && product.readyStock !== false);
  if (cart.some(item => item.partner)) return hasDrink ? `${DRINK_ORDER_NOTICE}\n其他商品依庫存安排，配送由客服確認。` : "商品依實際庫存安排，出貨與配送由客服確認。";
  if (hasDrink && hasReady) return MIXED_ORDER_NOTICE;
  return hasDrink ? DRINK_ORDER_NOTICE : READY_STOCK_ORDER_NOTICE;
}

function cleanupExpiredStates(now = Date.now()) {
  for (const [userId, state] of states) {
    if (now - Number(state.lastActivity || 0) > STATE_TTL_MS) states.delete(userId);
  }
}

function getState(userId) {
  const now = Date.now();
  cleanupExpiredStates(now);
  if (!states.has(userId)) {
    if (states.size >= MAX_STATE_ENTRIES) {
      const oldest = [...states.entries()].sort((a, b) => (a[1].lastActivity || 0) - (b[1].lastActivity || 0))[0];
      if (oldest) states.delete(oldest[0]);
    }
    states.set(userId, { cart: [], checkout: null, lastActivity: now });
  }
  const state = states.get(userId);
  state.lastActivity = now;
  return state;
}

const cleanupTimer = setInterval(cleanupExpiredStates, STATE_CLEANUP_INTERVAL_MS);
cleanupTimer.unref?.();

function sanitizeUserText(value, maxLength = 500) {
  return String(value || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function pb(action, params = {}) {
  return new URLSearchParams({ action, ...params }).toString();
}

function parsePB(data = "") {
  const params = new URLSearchParams(data);
  return {
    action: params.get("action") || "",
    productId: params.get("productId") || "",
    qty: Number(params.get("qty") || 0),
  };
}

function quick(items) {
  return {
    items: items.slice(0, 13).map((item) => ({
      type: "action",
      action: item.uri
        ? { type: "uri", label: item.label, uri: item.uri }
        : { type: "message", label: item.label, text: item.text || item.label },
    })),
  };
}

function textMsg(text, items = []) {
  const message = { type: "text", text };
  if (items.length) message.quickReply = quick(items);
  return message;
}

function buttonAction(button) {
  if (button.uri) return { type: "uri", label: button.label, uri: button.uri };
  return {
    type: "message",
    label: button.label,
    text: button.text || button.label,
  };
}

function mainQuick() {
  return [
    { label: "申請試喝", text: "申請試喝" },
    { label: "看產品", text: "看產品" },
    { label: "幫我選產品", text: "幫我推薦" },
    { label: "怎麼使用", text: "怎麼使用" },
    { label: "常見問題", text: "常見問題" },
    { label: "購物車", text: "查看購買清單" },
    { label: "人工客服", text: "我要人工客服" },
  ];
}

const PICKUP_INQUIRY_REPLY = "您好，請問您想訂購哪一款商品呢？我們可以依您的需求協助確認取貨或配送方式。";

function serviceInquiryReply(text) {
  const question = text.replace(/[？?。！!\s]+$/u, "");
  if (/^(?:請問)?(?:可以|能|可否|能否|我要|我想|能不能)?(?:預約)?(?:門市)?(?:自取|面交|取貨)(?:嗎|呢|可以嗎)?$/u.test(question)) {
    return PICKUP_INQUIRY_REPLY;
  }
  if (/^(?:請問)?(?:營業時間(?:是什麼|是幾點)?|門市時間|幾點營業|幾點關門|假日預約|預約門市)(?:嗎|呢)?$/u.test(question)) {
    return "您好，商品諮詢及訂購皆可透過官方 LINE 留言，我們會依序回覆您。";
  }
  if (/^(?:請問)?(?:仙加味|你們|門市|店面)?(?:的)?(?:地址(?:在哪裡|在哪|是什麼)?|在哪裡|位於哪裡|在哪)(?:嗎|呢)?$/u.test(question)) {
    return "我們位於台北萬華，商品諮詢、訂購及配送皆可透過官方 LINE 聯繫。";
  }
  return "";
}

function storeServiceText() {
  return "商品諮詢、訂購及配送，歡迎透過官方 LINE 聯繫。請直接留下商品、規格、數量或配送需求，客服會協助確認。";
}

function flexCard(title, description, buttons = []) {
  const footerButtons = buttons.slice(0, 5).map((button, index) => ({
    type: "button",
    style: index === 0 ? "primary" : "secondary",
    ...(index === 0 ? { color: "#0B1F3B" } : {}),
    action: buttonAction(button),
  }));

  return {
    type: "flex",
    altText: title,
    contents: {
      type: "bubble",
      body: {
        type: "box",
        layout: "vertical",
        spacing: "md",
        backgroundColor: "#F7F4ED",
        contents: [
          { type: "text", text: title, weight: "bold", size: "xl", color: "#0B1F3B", wrap: true },
          { type: "text", text: description, size: "md", color: "#333333", wrap: true },
        ],
      },
      ...(footerButtons.length
        ? {
            footer: {
              type: "box",
              layout: "vertical",
              spacing: "sm",
              backgroundColor: "#E8EDF2",
              contents: footerButtons,
            },
          }
        : {}),
    },
  };
}

// Essential actions belong in the message, not only in transient quick replies.
function choiceCard(title, description, buttons, fallbackCommands = true) {
  const card = flexCard(title, description);
  card.contents.footer = {
    type: "box", layout: "vertical", spacing: "xs", backgroundColor: "#E8EDF2",
    contents: buttons.map(button => ({
      type: "button", height: "sm", style: "secondary", action: buttonAction(button),
    })),
  };
  const commands = buttons.filter(button => !button.uri).map(button => button.text || button.label);
  const fallback = fallbackCommands && commands.length
    ? title + "。若按鈕未顯示，可直接輸入：" + commands.join("、") + "。"
    : title + "。若看不到完整內容，請輸入「人工客服」。";
  card.altText = fallback.length <= 400 ? fallback : title + "。若看不到按鈕，請輸入「人工客服」。";
  return card;
}

const checkoutPaymentButtons = ["現金付款", "匯款", "貨到付款", "取消"].map(label => ({ label, text: label }));
const checkoutShippingButtons = ["宅配", "7-11賣貨便", "雙北親送", "取消"].map(label => ({ label, text: label }));
const cooperationCancel = { label: "取消", text: "取消合作洽談" };
const cooperationCategories = [
  { label: "批發／採購", text: "合作類型｜批發採購" },
  { label: "經銷合作", text: "合作類型｜經銷" },
  { label: "零售通路／寄賣", text: "合作類型｜通路寄賣" },
  { label: "產品開發", text: "合作類型｜產品開發" },
  { label: "鹿角原料合作", text: "合作類型｜鹿角原料" },
  { label: "品牌／異業", text: "合作類型｜品牌異業" },
  { label: "其他合作", text: "合作類型｜其他合作" },
  cooperationCancel,
];
const cooperationDetails = [
  { label: "了解商品", text: "合作需求｜了解商品" },
  { label: "索取報價", text: "合作需求｜索取報價" },
  { label: "批量採購", text: "合作需求｜批量採購" },
  { label: "寄賣／通路", text: "合作需求｜寄賣通路" },
  { label: "品牌合作", text: "合作需求｜品牌合作" },
  { label: "其他／自行輸入", text: "合作需求｜其他" },
  cooperationCancel,
];
// Follow the existing mobile menu convention: at most three persistent
// actions per message. Keep every command in the first altText for the
// plain-text fallback, which uses the first message from this reply.
function cooperationChoiceCards(title, description, buttons) {
  const firstAltText = choiceCard(title, description, buttons).altText;
  const cards = [];
  for (let start = 0; start < buttons.length; start += 3) {
    const index = cards.length + 1;
    const total = Math.ceil(buttons.length / 3);
    const card = choiceCard(title + `（${index}/${total}）`, description, buttons.slice(start, start + 3));
    card.contents.size = "kilo";
    card.contents.body.backgroundColor = "#F7F4ED";
    if (start === 0) card.altText = firstAltText;
    cards.push(card);
  }
  return cards;
}
function cooperationCategoryCard() {
  return cooperationChoiceCards("仙加味｜商家合作洽談", "請點選一個合作類型。", cooperationCategories);
}
function cooperationDetailsCard() {
  return cooperationChoiceCards("選擇合作需求", "請點選主要需求，也可以直接輸入商品與預估數量。", cooperationDetails);
}
function cooperationConfirmCard(inquiry, durable) {
  const id = inquiry.receiptPayload?.id;
  const buttons = [
    ...(!durable || id ? [{ label: "確認送出", text: durable ? "確認送出合作洽談｜" + id : "確認送出合作洽談" }] : []),
    { label: "重新填寫", text: "商家合作" }, cooperationCancel,
  ];
  return choiceCard("確認合作洽談內容",
    `類型：${inquiry.data.category}
商家與聯絡方式：${inquiry.data.business}
合作需求：${inquiry.data.details}

確認後會通知仙加味負責人接續洽談，尚不代表合作成立。`,
    buttons, false);
}

// Keep ingredient and recipe navigation in the chat history rather than
// transient quick replies. The alt text retains the answer and typed fallback.
function websiteUsageCard(result, inForm = false) {
  const description = result.text + (inForm
    ? "\n\n這則訊息未填入表單。要繼續原本的步驟，請依先前的提示填寫。"
    : "");
  const card = flexCard("仙加味｜料理與成分指南", description, result.items);
  const primary = result.items[0]?.uri;
  const commands = result.items.filter(item => !item.uri).map(item => item.text || item.label);
  const fallback = description + "\n\n可輸入：" + commands.join("、") + "。";
  const withLink = primary ? fallback + "\n" + primary : fallback;
  card.altText = withLink.length <= 400 ? withLink : fallback;
  return card;
}

function fallbackReplyText(messages) {
  const list = Array.isArray(messages) ? messages : [messages];
  for (const message of list) {
    if (message?.type === "text" && message.text) return String(message.text).slice(0, 5000);
    if (message?.type === "flex" && message.altText) return String(message.altText).slice(0, 5000);
  }
  return "仙加味已收到您的訊息，請稍候再試一次，或輸入「人工客服」。";
}

// LINE reply tokens are single-use. On a transport timeout or 5xx the
// first message may already have been accepted, so a second fallback send
// can only waste time or attempt to reuse a spent reply token.
// Try a plain-text fallback solely after a definitive 400 that is not a
// reply-token validation failure (usually an invalid Flex message).
function canUseTextFallback(error){
  const status=Number(error?.status??error?.response?.status??error?.originalError?.response?.status);
  if(status!==400)return false;
  let description='';
  try{description=JSON.stringify(error?.body??error?.response?.data??error?.originalError?.response?.data??{});}
  catch{return false;}
  // A generic HTTP 400 is not proof the one-time replyToken is unused.
  // Retry only when LINE explicitly identifies a malformed messages[N]
  // payload. Ambiguous 400s must fail closed like transport/5xx errors.
  if (/replytoken|reply[ _-]?token/i.test(description)) return false;
  return /messages\s*\[\s*\d+\s*\]/i.test(description);
}
// One LINE reply token may be accepted only once. Track attempts, not only
// successful API acknowledgements: a transport timeout might have delivered.
// Retain 30 minutes to cover the platform redelivery period, with a bounded
// in-process cache. The explicitly rejected malformed Flex -> text fallback
// happens INSIDE the same claim and remains permitted.
const attemptedReplyTokens = new Map();
const REPLY_TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_REPLY_TOKEN_ENTRIES = 15000;
let lastReplyTokenPruneAt = 0;
function claimReplyToken(token) {
  const id = String(token || "").trim();
  if (!id) return false;
  const now = Date.now();
  if (now - lastReplyTokenPruneAt > 60000 ||
      attemptedReplyTokens.size >= MAX_REPLY_TOKEN_ENTRIES) {
    for (const [key, time] of attemptedReplyTokens) {
      if (now - time > REPLY_TOKEN_TTL_MS) attemptedReplyTokens.delete(key);
    }
    lastReplyTokenPruneAt = now;
  }
  if (attemptedReplyTokens.has(id)) return false;
  if (attemptedReplyTokens.size >= MAX_REPLY_TOKEN_ENTRIES)
    attemptedReplyTokens.delete(attemptedReplyTokens.keys().next().value);
  attemptedReplyTokens.set(id, now);
  return true;
}
async function reply(token, messages) {
  replyObservation.attempt();
  if (!client) {
    lastReplyError = "LINE credentials are not configured";
    console.warn("LINE credentials are not configured; reply skipped.");
    return false;
  }

  // A handler-exception fallback must never reuse a token that an earlier
  // route may already have sent or sent ambiguously; ask for a NEW message.
  if (!claimReplyToken(token)) {
    console.warn("[XJW_LINE_REPLY] duplicate or missing reply token blocked");
    return false;
  }
  const normalized = Array.isArray(messages) ? messages : [messages];
  try {
    await client.replyMessage({ replyToken: token, messages: normalized });
    lastReplySuccessAt = new Date().toISOString();
    replyObservation.acknowledge();
    lastReplyError = "";
    return true;
  } catch (error) {
    const status=Number(error?.status??error?.response?.status??error?.originalError?.response?.status);
    lastReplyError=Number.isInteger(status)&&status>0
      ? "LINE API returned status "+status
      : "LINE API request failed before reliable acknowledgement";
    console.error("LINE 回覆失敗（不記錄顧客內容）：",lastReplyError);

    if (normalized.some((message) => message?.type !== "text")&&canUseTextFallback(error)) {
      try {
        await client.replyMessage({
          replyToken: token,
          messages: [{
            type: "text",
            text: fallbackReplyText(normalized),
            quickReply: {
              items: mainQuick().slice(0, 13).map((item) => ({
                type: "action",
                action: { type: "message", label: item.label, text: item.text },
              })),
            },
          }],
        });
        lastReplySuccessAt = new Date().toISOString();
        replyObservation.acknowledge();
        // Recovery succeeded; never leave the previous rejected Flex as a live error.
        lastReplyError = "";
        return true;
      } catch (fallbackError) {
        const fallbackStatus=Number(fallbackError?.status??fallbackError?.response?.status);
        lastReplyError+=" | text fallback "+(Number.isInteger(fallbackStatus)&&fallbackStatus>0
          ? "HTTP "+fallbackStatus:"status unconfirmed");
        console.error("LINE 純文字備援回覆失敗（無顧客資料）：", lastReplyError);
      }
    }
    replyObservation.failProvider();
    return false;
  }
}

function productBubble(product) {
  const retailPrice = Number(product.price);
  const orderable = product.quoteOnly !== true && Number.isFinite(retailPrice) && retailPrice > 0;
  const originalPrice = Number(product.originalPrice);
  const discounted = orderable && Number.isFinite(originalPrice) && originalPrice > retailPrice;
  const unit = orderUnit(product);
  const priceLine = discounted ? `優惠價 ${money(retailPrice)}／${unit}` :
    orderable ? (product.priceLabel || `售價 ${money(retailPrice)}／${unit}`) : "金額、優惠與折扣由專人確認";
  const offers = orderable ? (product.offers || []) : [];
  const productUrl = absoluteUrl(product.page || "products.html");
  const productImage = absoluteUrl(product.image || "images/logo.png");

  return {
    type: "bubble",
    size: "kilo",
    hero: {
      type: "image",
      url: productImage,
      size: "full",
      aspectRatio: "1:1",
      aspectMode: "fit",
      backgroundColor: "#EFE4D2",
      action: { type: "uri", uri: productUrl },
    },
    body: {
      type: "box",
      layout: "vertical",
      spacing: "md",
      flex: 0,
      contents: [
        { type: "text", text: product.displayName, weight: "bold", size: "xl", color: "#7B1E1E", wrap: true },
        {
          type: "text",
          text: `規格：${productSpecText(product)}`,
          size: "sm",
          color: "#555555",
          wrap: true,
        },
        ...(discounted ? [{ type: "text", text: `原價 ${money(originalPrice)}／${unit}`, size: "xs", color: "#666666", decoration: "line-through", wrap: true }] : []),
        { type: "text", text: priceLine, weight: "bold", color: "#7B1E1E", size: "sm", wrap: true },
        ...(offers.length ? [{ type: "text", text: offers.map(offer => `${offer.label}｜${money(offer.total)}／${offer.qty}${orderUnit(product)}`).join("\n"), size: "xs", color: "#8C4719", wrap: true }] : []),
        { type: "text", text: product.fulfillmentType === "made-to-order-drink" ? "接單製作，約 5～7 個工作天出貨；配送時間另計。" : "依現貨安排出貨，配送時間另計。", size: "xs", color: "#666666", wrap: true },
      ],
    },
    footer: {
      type: "box",
      layout: "vertical",
      spacing: "sm",
      contents: [
        {
          type: "button",
          style: "primary",
          color: "#7B1E1E",
          action: { type: "message", label: orderable ? "選擇數量" : "詢問價格", text: `選擇數量｜${product.id}` },
        },
        {
          type: "button",
          style: "secondary",
          action: { type: "uri", label: "官網完整介紹", uri: productUrl },
        },
        {
          type: "button",
          style: "secondary",
          action: { type: "message", label: "使用方式", text: `使用方式｜${product.id}` },
        },
      ],
    },
  };
}

function partnerProductBubble(product) {
  const isDanshen = product.id === "danshen-tea-collection";
  const productUrl = absoluteUrl(product.page);
  const retail = partnerRetail(product);
  return {
    type: "bubble",
    size: "kilo",
    hero: {
      type: "image",
      url: `${require("./line-image-safety-core").PUBLIC_BASE_URL}/assets/partner-product/${encodeURIComponent(product.id)}.jpg?v=${encodeURIComponent(PARTNER_CAROUSEL_VERSION + ":" + product.image)}`,
      size: "full",
      aspectRatio: "1:1",
      aspectMode: "fit",
      backgroundColor: "#EFE4D2",
      action: { type: "uri", uri: productUrl },
    },
    body: {
      type: "box",
      layout: "vertical",
      spacing: "md",
      flex: 0,
      contents: [
        { type: "text", text: product.name, weight: "bold", size: "xl", color: "#7B1E1E", wrap: true },
        { type: "text", text: `規格：${product.specification}\n${retail ? retail.label : "售價請洽 LINE 客服確認"}${PARTNER_SOUP_BLOCK_IDS.has(product.id) ? "\n" + PARTNER_SOUP_BLOCK_SOURCE : ""}`, size: "sm", color: "#555555", wrap: true },
      ],
    },
    footer: {
      type: "box",
      layout: "vertical",
      spacing: "sm",
      contents: [
        { type: "button", style: "primary", color: "#7B1E1E",
          action: { type: "message", label: isDanshen ? "選擇六種口味" : "選擇數量", text: isDanshen ? "丹參茶包系列" : `選擇其他商品數量｜${product.id}` } },
        { type: "button", style: "secondary",
          action: { type: "uri", label: "商品詳細介紹", uri: productUrl } },
        { type: "button", style: "secondary",
          action: { type: "message", label: "人工客服", text: "我要人工客服" } },
      ],
    },
  };
}

function productCarousel(start = 0) {
  const coreIds = new Set(DATA.products.map(product => product.id));
  const otherCards = publicCatalog.current().filter(product => !coreIds.has(product.id));
  const allPublicProducts = [...DATA.products.map(productBubble), ...otherCards.map(partnerProductBubble)];
  const startIndex = Math.max(0, Number.isInteger(start) ? start : 0);
  const remaining = allPublicProducts.slice(startIndex);
  if (!remaining.length) return textMsg("目前沒有更多公開商品，請重新查看全部商品。", [{ label: "全部商品", text: "看產品" }]);
  // LINE Flex 每組至多 12 張；每次回覆至多 5 則。超過 60 張時保留下一頁入口。
  const hasNextPage = remaining.length > 60;
  const display = remaining.slice(0, hasNextPage ? 48 : 60);
  const pages = [];
  for (let i = 0; i < display.length; i += 12) {
    pages.push({
      type: "flex",
      altText: "仙加味全部商品｜左右滑動查看",
      contents: { type: "carousel", contents: display.slice(i, i + 12) },
    });
  }
  if (hasNextPage) pages.push(textMsg("還有更多商品，請點選繼續查看。", [
    { label: "繼續查看商品", text: `商品下一頁｜${startIndex + display.length}` },
    { label: "全部商品", text: "看產品" },
  ]));
  return pages.length === 1 ? pages[0] : pages;
}

function productMenuReply() {
  return productCarousel();
}

// 顧客端「訂購與試喝」選單只提供導覽，不建立訂單、不清除購買清單。
function purchaseServiceReply(state = {}) {
  if (state.checkout || state.businessInquiry || state.merchantOrderInquiry ||
      state.merchantQuickOrder || state.consumerCustomQuantityId) {
    return flexCard("繼續填寫", "你還有一筆未完成的填寫或申請。請依上一則提示繼續；需要協助時，可點選人工客服。", [
      { label: "人工客服", text: "我要人工客服" },
    ]);
  }
  // 正文不使用試喝專用卡片辨識詞，避免被舊視覺守門員誤判成試喝申請卡。
  return {
    type: "flex",
    altText: "仙加味｜選購服務",
    contents: mascotBubble(
      "選購服務｜小老闆幫你整理",
      "請選擇想了解的服務。商品、數量、金額及配送由仙加味官方 LINE 客服協助確認；送出需求不代表訂單成立。",
      [
        { label: "免費試喝", text: "試喝" },
        { label: "選購商品", text: "看產品" },
        { label: "查看購買清單", text: "查看購買清單" },
        { label: "價格與配送", text: "常見問題" },
        { label: "人工客服", text: "我要人工客服" },
      ],
      "service"
    ),
  };
}

function priceCarousel() {
  return productCarousel();
}

function orderUnit(product) {
  const unit = String(product?.unit || "").trim();
  if (unit && unit !== "件") return unit;
  const spec = String(product?.spec || product?.size || product?.specification || "");
  const match = spec.match(/[／/]\s*(罐|包|盒|瓶|袋|組|條|入|片|塊|支|個)(?:\b|[（(\s]|$)/u);
  return match ? match[1] : (unit || "件");
}

function qtyMenu(product) {
  const standardOptions = Array.isArray(product.quantityOptions) && product.quantityOptions.length
    ? product.quantityOptions : [1, 2, 3, 5];
  const retailPrice = Number(product.price);
  const canOrder = product.quoteOnly !== true && Number.isFinite(retailPrice) && retailPrice > 0;
  const promotionalOptions = canOrder ? (product.offers || []).map(offer => Number(offer.qty)) : [];
  const options = [...new Set([...promotionalOptions, ...standardOptions.map(Number)])]
    .filter(qty => Number.isInteger(qty) && qty > 0 && qty <= 99).slice(0, 3);
  const buttons = options.map(qty => {
    const quantity = Number(qty);
    const validQuantity = Number.isInteger(quantity) && quantity > 0 && quantity <= 99;
    if (!validQuantity) return null;
    const total = canOrder ? calcItem(product, quantity).total : 0;
    return {
      label: `${quantity}${orderUnit(product)}${canOrder ? `｜${money(total)}` : ""}`,
      text: `${canOrder ? "加入購物車" : "詢價數量"}｜${product.id}｜${quantity}`
    };
  }).filter(Boolean);
  buttons.push({ label: "其他數量", text: `自訂數量｜${product.id}` });
  return flexCard(
    `${product.displayName}｜${canOrder ? "選擇數量" : "詢問數量"}`,
    `${productSpecText(product)}\n數量單位：${orderUnit(product)}（依上方商品規格）\n${canOrder ? "點選數量即可加入購物車。" : "點選數量即可詢價。"}`,
    buttons
  );
}

function calcItem(product, qty) {
  const offers = [...product.offers].sort((a, b) => Number(b.qty) - Number(a.qty));
  let remain = qty;
  let total = 0;
  const labels = [];

  for (const offer of offers) {
    const count = Math.floor(remain / Number(offer.qty));
    if (count) {
      remain -= count * Number(offer.qty);
      total += count * Number(offer.total);
      labels.push(`${offer.label}×${count}`);
    }
  }

  if (remain) {
    total += remain * Number(product.price || 0);
    labels.push(`單${product.unit || "件"}×${remain}`);
  }

  return { total, label: labels.join("＋") || `${qty}${product.unit || "件"}` };
}

function addCart(state, product, qty) {
  if (product.quoteOnly) return false;
  const existing = state.cart.find((item) => item.id === product.id);
  if (existing) existing.qty += qty;
  else state.cart.push({ id: product.id, name: product.displayName, qty, unit: product.unit || "件" });

  const item = state.cart.find((cartItem) => cartItem.id === product.id);
  const calculated = calcItem(product, item.qty);
  item.total = calculated.total;
  item.label = calculated.label;
}

function cartTotal(cart) {
  return cart.reduce((sum, item) => sum + Number(item.total || 0), 0);
}

function cartFlex(state) {
  const buildCartCard = (description, buttons) => {
    const message = flexCard("購物車｜小老闆幫你整理", description, buttons);
    message.contents.size = "mega";
    return message;
  };

  if (!state.cart.length) {
    return buildCartCard("目前還沒有選購商品，請點「看產品」開始選購。", [
      { label: "看產品", text: "看產品" },
      { label: "人工客服", text: "我要人工客服" },
    ]);
  }

  if (hasUnavailableCombo(state.cart)) {
    return buildCartCard("清單含有目前無法選購的舊組合。請先移除舊組合，或聯絡人工客服協助確認。", [
      { label: "人工客服", text: "我要人工客服" },
      { label: "移除舊組合", text: "移除舊組合" },
    ]);
  }

  const lines = state.cart
    .map((item, index) => `${index + 1}. ${item.name} × ${item.qty}${item.unit}${!item.trial && Number(item.total) > 0 ? `｜${money(item.total)}` : ""}`)
    .join("\n\n");

  return buildCartCard(`選購明細：\n${lines}\n\n${cartSubtotalNotice(state.cart)}（送出不代表訂單成立）\n\n出貨說明：${orderNoticeForCart(state.cart)}`, [
    { label: "送出選購需求", text: "開始結帳" },
    { label: "繼續選購", text: "看產品" },
    { label: "清空購物車", text: "清空購物車" },
  ]);
}

const MASCOT_PATHS = {
  welcome: mascotAssetUrl("welcome"),
  recommend: mascotAssetUrl("recommend"),
  usage: mascotAssetUrl("usage"),
  faq: mascotAssetUrl("faq"),
  service: mascotAssetUrl("service"),
  brand: mascotAssetUrl("brand"),
};

function mascotPoseForTitle(title = "") {
  if (/常見問題|FAQ/.test(title)) return "faq";
  if (/客服|聯絡|確認|訂單|結帳|門市/.test(title)) return "service";
  if (/使用|沖泡|燉湯|料理/.test(title)) return "usage";
  if (/推薦|幫你選|怎麼選/.test(title)) return "recommend";
  if (/傳承|故事|品牌|漢方|百科|資料/.test(title)) return "brand";
  return "welcome";
}

function mascotBubble(title, description, buttons, pose = "") {
  const bubble = flexCard(title, description, buttons).contents;
  bubble.size = "mega";
  const imagePath = MASCOT_PATHS[pose || mascotPoseForTitle(title)] || MASCOT_PATHS.welcome;
  bubble.hero = {
    type: "image",
    url: absoluteUrl(imagePath),
    size: "full",
    aspectRatio: "1:1",
    aspectMode: "fit",
    backgroundColor: "#EFE4D2",
    action: { type: "uri", uri: absoluteUrl("brand.html") },
  };
  return bubble;
}

function mascotWelcomeReply() {
  return {
    type: "flex",
    altText: "歡迎來到仙加味",
    contents: mascotBubble(
      "歡迎來到仙加味",
      `您好，歡迎來到仙加味。\n\n${PUBLIC_BRAND_INTRO}\n\n${MIXED_ORDER_NOTICE}`,
      [
        { label: "看產品", text: "看產品" },
        { label: "幫我推薦", text: "幫我推薦" },
        { label: "搜尋商品與問答", text: "搜尋商品與問答" },
        { label: "人工客服", text: "我要人工客服" },
      ]
    ),
  };
}
function recommendReply() {
  const cards = [
    mascotBubble(
      "依日常使用方式幫你選",
      "先想想平常怎麼飲用：想用熱水化開、開罐即飲，還是加入自己的飲品？往右滑比較使用方式，再選商品查看正式規格與價格。第一次認識也可以先查看試喝資訊。",
      [
        { label: "看產品", text: "看產品" },
        { label: "搭配組合", text: "搭配組合" },
        { label: "人工客服", text: "我要人工客服" },
      ]
    ),
    flexCard(
      "固定日常安排",
      "龜鹿膏可直接食用或用熱水化開；龜鹿飲30cc玻璃罐開罐即可飲用，180cc鋁袋撕開即可飲用。兩種龜鹿飲開封後都請儘速飲用完畢，保存方式依正式商品說明。",
      [
        { label: "看龜鹿膏", text: "產品詳情｜guilu-gao" },
        { label: "看30cc", text: "產品詳情｜guilu-drink-30" },
        { label: "看180cc", text: "產品詳情｜guilu-drink-180" },
      ]
    ).contents,
    flexCard(
      "自行搭配飲品",
      "平常會準備溫開水、牛奶或豆漿的話，可查看鹿茸粉：依個人習慣取適量，加入飲品攪拌均勻。個人體質、疾病與用藥問題請由人工客服接續，必要時轉介中醫師協助判斷。",
      [
        { label: "看鹿茸粉", text: "產品詳情｜luerong-fen" },
        { label: "怎麼使用", text: "怎麼使用" },
        { label: "人工客服", text: "我要人工客服" },
      ]
    ).contents,
    flexCard(
      "第一次認識龜鹿飲",
      "想先認識龜鹿飲的風味與包裝，可以查看30cc玻璃罐試喝方案。先確認試喝內容、運費及申請條件，再決定是否申請；不會因查看資訊就成立訂單。",
      [
        { label: "查看試喝", text: "試喝" },
        { label: "看30cc", text: "產品詳情｜guilu-drink-30" },
        { label: "人工客服", text: "我要人工客服" },
      ]
    ).contents,
  ];

  return {
    type: "flex",
    altText: "仙加味怎麼選",
    contents: { type: "carousel", contents: cards },
  };
}

function comboReply() {
  return flexCard(
    "搭配組合｜依日常使用方式選擇",
    `搭配組合以產品型態、使用方式與生活情境為主：

・固定日常安排：龜鹿膏
・方便即飲：龜鹿飲30cc小玻璃罐／180cc鋁袋
・自行搭配飲品：鹿茸粉

若涉及個人體質、疾病、用藥或適不適合食用，會轉介合作中醫師協助判斷。`,
    [
      { label: "查看搭配組合", text: "搭配組合" },
      { label: "查看產品", text: "看產品" },
      { label: "人工客服", text: "我要人工客服" },
    ]
  );
}

function getCombo(index) {
  return (DATA.offers?.comboOffers || [])[Number(index)] || null;
}

function comboUnitPrice(combo) {
  if (!combo) return 0;
  return (combo.products || []).reduce((sum, component) => {
    const product = getProduct(component.productId);
    if (!product) return sum;
    return sum + calcItem(product, Number(component.qty || 0)).total;
  }, 0);
}

function comboPromotionLines(combo) {
  const lines = [];
  for (const component of combo?.products || []) {
    const product = getProduct(component.productId);
    if (!product) continue;
    const qty = Number(component.qty || 0);
    const exactOffer = product.offers.find((offer) => Number(offer.qty) === qty);
    if (exactOffer) {
      lines.push(`${product.displayName}：方案內容請由專人確認`);
    } else if (product.originalPrice && product.originalPrice > product.price) {
      lines.push(`${product.displayName}：優惠由專人確認`);
    }
  }
  return lines;
}

function comboQtyMenu(index) {
  const combo = getCombo(index);
  if (!combo) return comboMenuReply();
  const unitPrice = comboUnitPrice(combo);
  const quantities = Array.isArray(combo.quantityOptions) && combo.quantityOptions.length
    ? combo.quantityOptions.slice(0, 4)
    : [1, 2, 3, 5];
  const promotionLines = comboPromotionLines(combo);
  const description = [
    ...(combo.items || []).map((item) => `・${item}`),
    "",
    "組合價格與優惠由專人確認",
    `可選組數：${quantities.join("、")}組`,
    ...(promotionLines.length ? ["", "活動優惠以人工報價為準"] : []),
    "",
    orderNoticeForCombo(combo),
  ].join("\n");
  const buttons = quantities.map((qty) => ({
    label: `${qty}組`,
    text: `加入組合｜${index}｜${qty}`,
  }));
  buttons.push({ label: "其他搭配方案", text: "搭配組合" });
  return flexCard(`${combo.name}｜選擇組數`, description, buttons);
}

function addComboCart(state, combo, index, qty) {
  const id = `combo-${index}`;
  const existing = state.cart.find((item) => item.id === id);
  if (existing) existing.qty += qty;
  else state.cart.push({ id, name: combo.name, qty, unit: combo.unit || "組", comboIndex: Number(index) });
  const item = state.cart.find((cartItem) => cartItem.id === id);
  const unitPrice = comboUnitPrice(combo);
  item.total = unitPrice * item.qty;
  item.label = `搭配組合 × ${item.qty}組｜金額待確認`;
}

function comboMenuReply() {
  const combos = DATA.offers?.comboOffers || [];
  if (!combos.length) {
    return flexCard("搭配組合", "目前搭配組合由客服依需求協助整理。", [
      { label: "看產品", text: "看產品" },
      { label: "人工客服", text: "我要人工客服" },
    ]);
  }
  return {
    type: "flex",
    altText: "仙加味搭配組合",
    contents: {
      type: "carousel",
      contents: [
        flexCard(
          "日常搭配導覽",
          "依日常節奏查看搭配組合。每組價格、可選組數、活動與加入購物車功能都保留在各方案卡中。",
          [
            { label: "看產品", text: "看產品" },
            { label: "怎麼使用", text: "怎麼使用" },
            { label: "人工客服", text: "我要人工客服" },
          ]
        ).contents,
        ...combos.slice(0, 9).map((combo, index) => {
          const unitPrice = comboUnitPrice(combo);
          const quantities = combo.quantityOptions || [1, 2, 3, 5];
          const promotions = comboPromotionLines(combo);
          const description = [
            ...(combo.items || []).map((item) => `・${item}`),
            "",
            combo.desc || "",
            "",
            "組合價格與優惠由專人確認",
            `可選組數：${quantities.join("、")}組`,
            ...(promotions.length ? ["", "活動優惠以人工報價為準"] : []),
            "",
            orderNoticeForCombo(combo),
          ].join("\n");
          return flexCard(combo.name, description, [
            { label: "選擇組數", text: `搭配組數｜${index}` },
            { label: "看全部產品", text: "看產品" },
            { label: "人工客服", text: "我要人工客服" },
          ]).contents;
        }),
      ],
    },
  };
}

function comboDetailReply(index) {
  return comboQtyMenu(index);
}

function usageChooserReply() {
  return {
    type: "flex",
    altText: "仙加味產品使用方式",
    contents: {
      type: "carousel",
      contents: [
        mascotBubble(
          "產品使用方式導覽",
          "先選擇想了解的產品，再查看正式使用方式、成分、完整介紹與實際產品照片。",
          [
            { label: "看產品", text: "看產品" },
            { label: "幫我推薦", text: "幫我推薦" },
            { label: "人工客服", text: "我要人工客服" },
            { label: "認識成分", uri: absoluteUrl("ingredients.html") },
            { label: "看家常食譜", uri: absoluteUrl("recipes.html") },
          ]
        ),
        ...DATA.products.map((product) => usageReply(product).contents),
      ],
    },
  };
}

function usageReply(product) {
  return flexCard(
    `${product.displayName}｜使用方式`,
    `${(product.usage || []).join("\n\n")}\n\n成分：${(product.ingredients || []).join("、")}\n\n${orderNoticeForProduct(product)}`,
    [
      { label: "選擇數量", text: `選擇數量｜${product.id}` },
      { label: "完整介紹", uri: absoluteUrl(product.page || "products.html") },
      { label: "看實際產品照片", uri: absoluteUrl(product.officialOriginalImage || product.image || "images/logo.png") },
    ]
  );
}

function healthQuestionIntakeReply() {
  return flexCard(
    "仙加味｜先由人工客服協助",
    `您詢問的商品，我們可以先協助確認名稱、原料、包裝規格、價格及供貨方式。

至於個人體質、疾病、正在服用的藥物、禁忌或是否適合食用，因每個人的情況不同，仙加味不會自行做醫療判斷。

請先由仙加味人工客服接續。若需要醫療專業評估，我們可提供合作中醫師的諮詢資訊，由您自行決定是否聯絡。

若您已決定需要聯絡中醫師，也可回覆「轉介中醫師」。`,
    [
      { label: "仙加味人工客服", text: "我要人工客服" },
      { label: "查看商品資訊", text: "看產品" },
    ]
  );
}

function doctorReferralReply() {
  const referral = DATA.medicalReferral || {};
  const doctor = referral.doctor || "章無忌中醫師";
  const lineId = referral.lineId || "@changwuchi";
  const url = referral.url || "https://lin.ee/1MK4NR9";
  return flexCard(
    "仙加味轉介｜中醫師專業諮詢",
    `這部分會因每個人的身體狀況不同，建議由中醫師了解您的個人情況後再提供專業說明。

若您決定聯絡合作中醫師，可主動告知：
「您好，我是由仙加味介紹，想詢問【商品名稱】是否適合我的個人情況。」

➤ 中醫師：${doctor}
➤ LINE ID：${lineId}
➤ 中醫師 LINE：${url}

醫療及用藥資訊請直接向醫師說明，不需先提供給仙加味。是否適合使用由醫師獨立判斷。

後續一般食品及依法可由仙加味販售商品的價格、供貨和售後，仍可返回仙加味官方 LINE 詢問；須由醫療機構處理的藥品，依合法程序取得。`,
    [
      { label: "前往中醫師諮詢", uri: url },
      { label: "回仙加味詢問", text: "我要人工客服" },
      { label: "查看商品資訊", text: "看產品" },
    ]
  );
}

function huangdiNeijingReply() {
  const classic = DATA.classics?.huangdiNeijing || {};
  return flexCard(
    classic.title || "《黃帝內經》｜日常生活觀點",
    `${classic.usage || "仙加味以生活文化方式整理《黃帝內經》的飲食、作息與四時觀點。"}

這一層用來理解日常補養的節奏；《本草綱目》用於理解成分名稱與本草文化，現代藥典則用於理解正式品名與品質規格。產品資訊仍以實際成分、規格、保存與使用方式為準。`,
    [
      { label: "查看資料來源", uri: classic.sourceUrl || absoluteUrl("sources.html") },
      { label: "查看漢方百科", uri: absoluteUrl("hanfang-baike.html") },
      { label: "詢問日常安排", text: "幫我推薦" },
    ]
  );
}

function brandStoryReply() {
  return mascotBubble(
    "仙加味｜四代傳承",
    PUBLIC_BRAND_INTRO,
    [
      { label: "完整品牌故事", uri: absoluteUrl("brand.html") },
      { label: "查看產品", text: "看產品" },
      { label: "人工客服", text: "我要人工客服" },
    ]
  );
}

const APPROVED_FAQ = require("./data/approved-sales-faq-20261018.json");
const FAQ_TOPICS = [
  ["商品與規格", "FAQ｜商品與規格", "可查詢龜鹿膏、龜鹿飲30cc／180cc、鹿茸粉及其他正式商品規格。"],
  ["價格與優惠", "FAQ｜價格與優惠", "標準售價可在 LINE 查詢；優惠價請提供品項與數量，由客服確認。"],
  ["配送與付款", "FAQ｜配送與付款", "龜鹿飲接單後製作約5～7個工作天出貨；其他品項依現貨及配送方式確認。"],
  ["其他品牌商品", "FAQ｜其他品牌商品", "其他廠牌保留原廠商品名稱，不代表仙加味自製或代理。二珍寶、四珍寶另有各自的原廠配方；目前仙加味不自製龜鹿膠塊類。"],
];
function faqTopicReply(topic) {
  const row = FAQ_TOPICS.find(x => x[0] === topic);
  if (!row) return faqReply();
  const entries = Array.isArray(APPROVED_FAQ.entries) ? APPROVED_FAQ.entries : [];
  const buttons = topic === "商品與規格"
    ? [{label:"看產品",text:"看產品"},{label:"看使用方式",text:"使用方式"},{label:"丹參茶包",text:"丹參茶包系列"},{label:"人工客服",text:"我要人工客服"}]
    : topic === "價格與優惠"
    ? [{label:"查看價格與優惠",text:"價格方案"},{label:"人工客服",text:"我要人工客服"}]
    : topic === "配送與付款"
    ? [{label:"配送付款",text:"配送付款"},{label:"人工客服",text:"我要人工客服"}]
    : [{label:"其他商品",text:"其他廠牌"},{label:"人工客服",text:"我要人工客服"}];
  const examples = topic === "商品與規格" ? "可輸入：龜鹿膏、龜鹿飲30cc、鹿茸粉、丹參茶包系列。"
    : topic === "價格與優惠" ? "丹參茶包一盒 NT$480，共六款可選；其餘商品請用「查看價格與優惠」查詢。"
    : topic === "配送與付款" ? "實際付款、運費、到貨時間由客服依訂單確認。"
    : "可輸入原廠正式商品名稱，例如參仲四物飲、二珍寶、四珍寶。";
  buttons.splice(buttons.length - 1, 0, {label:"返回常見問題",text:"常見問題"});
  return {type:"flex",altText:row[1]+"。若需返回，請輸入「常見問題」。",contents:mascotBubble(row[1],row[2]+"\n\n"+examples,buttons,"faq")};
}
function faqAnswerReply(query) {
  const entries = Array.isArray(APPROVED_FAQ.entries) ? APPROVED_FAQ.entries : [];
  const normalized = String(query||"").replace(/\\s/g,"").toLowerCase();
  const found = entries.find(e => (e.keywords||[]).some(k=>String(k).replace(/\\s/g,"").toLowerCase()===normalized));
  if (!found) return faqReply();
  return {type:"flex",altText:"常見問題｜"+found.product,contents:mascotBubble(found.product,found.answer,[{label:"其他常見問題",text:"常見問題"},{label:"人工客服",text:"我要人工客服"}],"faq")};
}

function faqReply() {
  const menu = {
    type: "flex",
    altText: "仙加味常見問題",
    contents: mascotBubble(
      "常見問題｜小老闆幫你整理",
      "可先查看產品規格、價格方案、使用方式、配送付款與門市資訊。若仍有問題，直接留言即可由人工協助。",
      [
        { label: "商品規格與用法", text: "FAQ｜商品與規格" },
        { label: "價格與優惠", text: "FAQ｜價格與優惠" },
        { label: "配送與付款", text: "FAQ｜配送與付款" },
        { label: "其他品牌商品", text: "FAQ｜其他品牌商品" },
        { label: "人工客服", text: "我要人工客服" },
      ],
      "faq"
    ),
  };
  // Keep the existing five actions; the persistent search entry is the sixth.
  menu.contents.footer.contents.push({type:"button",height:"sm",style:"secondary",action:buttonAction({label:"搜尋商品與問答",text:"搜尋商品與問答"})});
  return menu;
}

function detectProduct(text) {
  const raw = String(text || "").normalize("NFKC").replace(/[【】\[\]（）()「」『』\s]/g, "").replace(/龟鹿/g,"龜鹿");
  const capacities = drinkCapacityValues(raw);
  const glass = /玻璃罐|玻璃瓶/.test(raw), pouch = /鋁袋/.test(raw);
  // A capacity is a complete numeric specification, never a suffix of another size.
  // Do not select a SKU when the customer gives an incompatible package or two sizes.
  if (capacities.length > 1 || (glass && pouch)) return null;
  if (capacities.length === 1) {
    const size = capacities[0];
    if (size === 30 && !pouch) return getProduct("guilu-drink-30");
    if (size === 180 && !glass) return getProduct("guilu-drink-180");
    return null;
  }
  const legacy = /龜鹿飲(30|180)(?![\d.])/.exec(raw);
  if (legacy) {
    if (legacy[1] === "30" && !pouch) return getProduct("guilu-drink-30");
    if (legacy[1] === "180" && !glass) return getProduct("guilu-drink-180");
    return null;
  }
  if (pouch) return getProduct("guilu-drink-180");
  if (glass) return getProduct("guilu-drink-30");
  if (/龜鹿膏/.test(raw)) return getProduct("guilu-gao");
  if (/鹿茸粉/.test(raw)) return getProduct("luerong-fen");
  return null;
}

function trialShippingOptions() {
  return (DATA.trialCampaign?.shippingOptions || [])
    .map((option) => ({
      id: String(option.id || "").trim(),
      label: String(option.label || "").trim(),
      fee: Number(option.fee),
    }))
    .filter((option) => option.id && option.label && Number.isFinite(option.fee) && option.fee >= 0);
}

function trialShippingOption(choice) {
  const value = String(choice || "");
  const options = trialShippingOptions();
  return options.find((option) => value.includes(option.id) || value.includes(option.label) || (/7-11/.test(value) && /7-11/.test(option.label)) || (/宅配/.test(value) && /宅配/.test(option.label))) || null;
}

function trialCampaignReply() {
  const trial = DATA.trialCampaign || {};
  const shippingOptions = trialShippingOptions();
  const shippingLines = shippingOptions.length
    ? shippingOptions.map((option) => `${option.label}運費${money(option.fee)}`)
    : ["配送費用由客服確認"];
  const buttons = shippingOptions.slice(0, 2).map((option) => ({
    label: `${option.label}${money(option.fee)}`.slice(0, 20),
    text: `試喝配送｜${option.id}`,
  }));
  buttons.push({ label: "詢問商品價格", text: "價格方案" });
  return {
    type: "flex",
    altText: trial.title || "龜鹿飲30cc試喝組",
    contents: mascotBubble(
      trial.title || "龜鹿飲30cc試喝組",
      [
        "內容：" + (trial.contents || "30cc小玻璃罐×3罐"),
        trial.productFeeText || "試喝品免費",
        ...shippingLines,
        "",
        trial.limitRule || "每位顧客、聯絡電話及收件地址限申請一次",
        trial.paymentRule || "試喝運費需先確認並完成付款，試喝組不使用貨到付款",
        trial.fulfillmentRule || DRINK_ORDER_NOTICE,
        "",
        "正式商品售價與活動資訊由 LINE 人工客服確認並回覆。",
      ].join("\n"),
      buttons,
      "service"
    ),
  };
}

// The deployed legacy CRM's idempotency is not yet live-certified. Do not
// automatically repeat an ambiguous write, even with the same request ID.
function trialCheckoutHold(state) {
  const checkout = state.checkout;
  return checkout?.trial && (checkout.sending || checkout.crmUncertain) ? checkout : null;
}
function trialCheckoutHoldReply(checkout) {
  if (checkout.sending) return textMsg("試喝申請正在確認中，請勿重複送出。");
  return flexCard("試喝申請結果待查",
    `尚未確認試喝申請是否已收件。查詢編號：${checkout.orderId}。請直接在本官方 LINE 對話請客服查詢，不需重新填寫或再次送出，也請先不要重複付款。`,
    [{ label: "人工客服", text: "我要人工客服" }]);
}
function startTrialCheckout(state, shippingChoice) {
  const hold = trialCheckoutHold(state);
  if (hold) return trialCheckoutHoldReply(hold);
  if (state.checkout) {
    return flexCard(
      state.checkout.trial ? "試喝資料填寫中" : "選購資料填寫中",
      "請繼續目前的填寫，或取消後再切換；您的購買清單會保留。",
      [{ label: "取消這次填寫", text: "取消" }, { label: "人工客服", text: "我要人工客服" }]
    );
  }
  const trial = DATA.trialCampaign || {};
  const option = trialShippingOption(shippingChoice);
  if (!option) {
    return flexCard(
      "試喝配送待確認",
      "目前無法讀取正式試喝配送費用，請先由人工客服協助確認，不會自行猜測運費。",
      [{ label: "人工客服", text: "我要人工客服" }, { label: "重新申請", text: "申請試喝" }]
    );
  }
  const shipping = option.label;
  const fee = option.fee;
  const trialName = String(trial.title || "龜鹿飲30cc試喝組");
  const trialContents = String(trial.contents || "30cc小玻璃罐×3罐");
  const trialItem = {
    id: "guilu-drink-30-trial",
    name: `${trialName}（${trialContents.replace(/^30cc小玻璃罐×/, "").replace(/罐$/, "罐")}）`,
    qty: 1,
    unit: "組",
    total: fee,
    label: `試喝品免費｜${shipping}運費${fee}元`,
    trial: true,
  };
  state.checkout = {
    step: "name",
    name: "",
    phone: "",
    payment: "匯款",
    shipping,
    address: "",
    trial: true,
    trialFee: fee,
    trialItem,
  };
  return flexCard(
    "申請試喝｜第一步",
    `${trialContents}，${trial.productFeeText || "試喝品免費"}；本次僅收${shipping}運費${fee}元。\n\n請直接回覆收件人姓名。`,
    [{ label: "取消", text: "取消" }, { label: "返回商品", text: "看產品" }, { label: "人工客服", text: "我要人工客服" }]
  );
}

function startCheckout(state) {
  if (hasUnavailableCombo(state.cart)) return cartFlex(state);
  const hold = trialCheckoutHold(state);
  if (hold) return trialCheckoutHoldReply(hold);
  if (state.checkout?.trial) {
    return flexCard("試喝資料填寫中", "請完成試喝填寫，或取消後再進行一般訂購；您的購買清單會保留。", [
      { label: "取消試喝填寫", text: "取消" }, { label: "人工客服", text: "我要人工客服" },
    ]);
  }
  state.checkout = { step: "name", name: "", phone: "", payment: "", shipping: "", address: "" };
  return flexCard("第一步｜收件姓名", "請輸入收件人姓名，例如 王先生。", [{ label: "取消", text: "取消" }]);
}

function cartSubtotalNotice(cart) {
  if (!cart.length || cart.some(item => item.trial || !Number.isFinite(Number(item.total)) || Number(item.total) <= 0)) {
    return "金額及運費由專人確認";
  }
  return `商品小計：${money(cartTotal(cart))}（未含運費）；配送及付款由專人確認`;
}

// Trial items belong to the active request, never to the retail cart.
function checkoutItems(state) {
  if (!state.checkout?.trial) return state.cart;
  return state.checkout.trialItem ? [state.checkout.trialItem] : [];
}

function orderSummary(state) {
  const checkout = state.checkout;
  const items = checkoutItems(state);
  const subject = checkout.trial ? "試喝內容" : "購買商品";
  const confirmation = checkout.trial ? "尚未送出" : "尚未成立訂單";
  const amount = checkout.trial ? `試喝品免費；僅收運費${money(checkout.trialFee)}` : cartSubtotalNotice(items);
  return flexCard(
    checkout.trial ? "確認試喝申請" : "確認選購需求",
    `${subject}：\n${items.map(item => `${item.name} × ${item.qty}${item.unit}`).join("\n")}\n\n${amount}（${confirmation}）\n姓名：${checkout.name}\n電話：${checkout.phone}\n付款：${checkout.payment}\n配送：${checkout.shipping}\n地址／門市：${checkout.address}\n\n${orderNoticeForCart(items)}`,
    [
      { label: "確認送出", text: "確認送出" },
      { label: "取消", text: "取消" },
    ]
  );
}

// Read-only navigation is never a name, phone or address, even mid-checkout.
function checkoutNavigationReply(state, text) {
  if (text === "繼續填寫") {
    const hold = trialCheckoutHold(state);
    if (hold) return trialCheckoutHoldReply(hold);
    const draft = state.checkout;
    if (!draft) return null;
    if (draft.sending) return textMsg("正在確認送出結果，請勿重複送出。");
    const cancel = { label: "取消這次填寫", text: "取消" };
    switch (draft.step) {
      case "name": return flexCard("繼續填寫｜收件姓名", "請輸入收件人姓名。", [cancel]);
      case "phone": return flexCard("繼續填寫｜收件電話", "請輸入手機或市內電話。", [cancel]);
      case "payment": return flexCard("繼續填寫｜付款方式", "請選擇現金付款、匯款或貨到付款。", checkoutPaymentButtons);
      case "shipping": return flexCard("繼續填寫｜配送方式", "請選擇宅配、7-11賣貨便或雙北親送。", checkoutShippingButtons);
      case "address": return flexCard("繼續填寫｜地址或門市", /7-11/.test(draft.shipping) ? "請回覆 7-11 門市名稱或門市地址。" : "請回覆完整收件地址。", [cancel]);
      case "confirm": return orderSummary(state);
      default: return flexCard("目前的填寫已保留", "請聯絡人工客服協助核對。", [{ label: "人工客服", text: "我要人工客服" }, cancel]);
    }
  }
  if (/^(看產品|查看產品|看商品|產品|產品總覽)$/.test(text)) return productMenuReply();
  if (/^(購物車|查看購物車|購買清單|查看購買清單)$/.test(text)) return cartFlex(state);
  if (text === "幫我推薦") return recommendReply();
  if (text === "搭配組合") return comboMenuReply();
  if (/^(常見問題|FAQ|問題整理)$/.test(text)) return faqReply();
  if (text.startsWith("FAQ｜")) return faqTopicReply(text.slice(4));
  if (text.startsWith("問答｜")) return faqAnswerReply(text.slice(3));
  if (/^(怎麼使用|使用方式|食用方式|產品怎麼用)$/.test(text)) return usageChooserReply();
  if (text.startsWith("使用方式｜")) {
    const product = getProduct(text.slice("使用方式｜".length));
    return product ? usageReply(product) : usageChooserReply();
  }
  if (/^(開始結帳|結帳|清空購物車|清空清單)$/.test(text)) {
    const hold = trialCheckoutHold(state);
    if (hold) return trialCheckoutHoldReply(hold);
    return textMsg("目前有資料正在填寫，您的購買清單未變動。請繼續填寫，或取消後再使用這個功能。", [
      { label: "取消這次填寫", text: "取消" }, { label: "人工客服", text: "我要人工客服" },
    ]);
  }
  if (text === "主選單" || text === "返回主選單") {
    const hold = trialCheckoutHold(state);
    if (hold) return trialCheckoutHoldReply(hold);
    if (state.checkout?.sending) return textMsg("正在確認送出結果，請勿重複送出。");
    return flexCard("目前的填寫已保留", "這次填寫還沒送出。請選擇繼續或取消。", [
      { label: "繼續填寫", text: "繼續填寫" }, { label: "取消這次填寫", text: "取消" }, { label: "人工客服", text: "我要人工客服" },
    ]);
  }
  return null;
}

async function saveCRM(payload) {
  if (!CRM_URL) return { ok: false, outcome: "not_sent", error: "CRM_URL is not configured" };
  const expectedOrderId = typeof payload?.orderId === "string" ? payload.orderId.trim() : "";
  if (!expectedOrderId) return { ok: false, outcome: "not_sent", error: "Missing request order ID" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CRM_TIMEOUT_MS);
  try {
    const response = await fetch(CRM_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, outcome: "unknown", error: "CRM HTTP " + response.status };
    if (result?.ok !== true || typeof result.orderId !== "string" || result.orderId !== expectedOrderId) {
      return { ok: false, outcome: "unknown", error: "CRM did not acknowledge the submitted order ID" };
    }
    return result;
  } catch (error) {
    const timedOut=error?.name==="AbortError";
    // The underlying transport error may contain a private CRM URL or
    // submitted order fields. Return only bounded, non-sensitive categories.
    console.error("[XJW_CRM_WRITE] "+(timedOut?"timeout":"request_failed"));
    return { ok: false, outcome: "unknown", error: timedOut?"CRM request timed out":"CRM request failed" };
  } finally {
    clearTimeout(timeout);
  }
}

async function continueCheckout(event, state, text) {
  const checkout = state.checkout;
  const hold = trialCheckoutHold(state);
  if (hold) return reply(event.replyToken, trialCheckoutHoldReply(hold));

  if (text === "取消") {
    state.checkout = null;
    return reply(event.replyToken, textMsg(checkout.trial ? "已取消試喝填寫，原購買清單不受影響。" : "已取消結帳。", mainQuick()));
  }

  if (checkout.step === "name") {
    const name = sanitizeUserText(text, 40);
    if (!name) return reply(event.replyToken, textMsg("請輸入收件人姓名。"));
    checkout.name = name;
    checkout.step = "phone";
    return reply(event.replyToken, flexCard("第二步｜收件電話", "請輸入手機或市話，例如 0912345678。", [{ label: "取消", text: "取消" }]));
  }

  if (checkout.step === "phone") {
    const phone = text.replace(/[^0-9]/g, "");
    if (!/^(09\d{8}|0\d{8,10})$/.test(phone)) {
      return reply(event.replyToken, textMsg("電話格式不完整，請輸入台灣手機或市內電話，例如 0912345678。", [{ label: "取消", text: "取消" }]));
    }
    checkout.phone = phone;
    if (checkout.trial) {
      checkout.step = "address";
      return reply(event.replyToken, flexCard(
        "第三步｜地址或門市",
        /7-11/.test(checkout.shipping) ? "請回覆7-11門市名稱或門市地址。" : "請回覆完整收件地址。",
        [{ label: "取消", text: "取消" }]
      ));
    }
    checkout.step = "payment";
    return reply(event.replyToken, choiceCard("第三步｜付款方式", "請點選付款偏好。", checkoutPaymentButtons));
  }

  if (checkout.step === "payment") {
    if (!/現金|匯款|貨到付款/.test(text)) {
      return reply(event.replyToken, choiceCard("第三步｜付款方式", "請從下方選擇付款方式。", checkoutPaymentButtons));
    }
    checkout.payment = /貨到付款/.test(text) ? "貨到付款" : /匯款/.test(text) ? "匯款" : "現金付款";
    checkout.step = "shipping";
    return reply(event.replyToken, choiceCard("第四步｜配送方式", "請點選配送偏好。", checkoutShippingButtons));
  }

  if (checkout.step === "shipping") {
    if (/自取|面交/.test(text)) {
      return reply(event.replyToken, textMsg(PICKUP_INQUIRY_REPLY));
    }
    if (!/宅配|7-11|賣貨便|雙北|親送/.test(text)) {
      return reply(event.replyToken, choiceCard("第四步｜配送方式", "請從下方選擇配送方式。", checkoutShippingButtons));
    }
    checkout.shipping = /7-11|賣貨便/.test(text)
      ? "7-11賣貨便"
        : /雙北|親送/.test(text)
          ? "雙北親送"
          : "宅配";


    checkout.step = "address";
    return reply(
      event.replyToken,
      flexCard(
        "第五步｜地址或門市",
        checkout.shipping === "7-11賣貨便" ? "請回覆 7-11 門市名稱或門市地址。" : "請回覆完整收件地址。",
        [{ label: "取消", text: "取消" }]
      )
    );
  }

  if (checkout.step === "address") {
    const address = sanitizeUserText(text, 160);
    if (address.length < 2) return reply(event.replyToken, textMsg("請輸入完整地址或 7-11 門市資料。"));
    checkout.address = address;
    checkout.step = "confirm";
    return reply(event.replyToken, orderSummary(state));
  }

  if (checkout.step === "confirm") {
    if (text !== "確認送出") return reply(event.replyToken, orderSummary(state));

    if (checkout.sending) return reply(event.replyToken, textMsg("訂單正在確認中，請稍候，不需要重複送出。"));
    const items = checkoutItems(state);
    if (!items.length && checkout.trial) return reply(event.replyToken, textMsg("無法確認這筆試喝內容。請取消後重新選擇配送，或洽人工客服。", [{ label: "取消", text: "取消" }, { label: "人工客服", text: "我要人工客服" }]));
    if (hasUnavailableCombo(items)) return reply(event.replyToken, cartFlex(state));
    const finalNotice = orderNoticeForCart(items);
    // 一般購物需求只交人工報價，不送未確認金額至正式 CRM 訂單。
    if (!checkout.trial) {
      const summary = "【LINE 選購需求｜待人工報價】\n" + state.cart.map(v=>v.name+" × "+v.qty+v.unit).join("\n") + "\n聯絡人："+checkout.name+"\n電話："+checkout.phone+"\n付款偏好："+checkout.payment+"\n配送："+checkout.shipping+"\n地址："+checkout.address+"\n價格、優惠、運費及正式訂單均待人工確認。";
      // The checkout guard above relies on this flag. Hold it throughout
      // the manager push, including loading animation and a failed result.
      checkout.sending = true;
      let sent;
      try {
        sent = await withLineLoadingIndicator(event, () =>
          ownerAlert.pushOwnerAlert(event, summary).catch(() => {
            console.error("[XJW_QUOTE_REQUEST] notification failed (details withheld)");
            return false;
          }));
      } finally {
        checkout.sending = false;
      }
      if (sent) { state.cart=[]; state.checkout=null; }
      return reply(event.replyToken, sent
        ? textMsg("選購需求已送出，仙加味將由專人確認報價、優惠、運費及交期；目前尚未成立正式訂單。", mainQuick())
        : choiceCard("選購需求待確認", "需求暫未確認送達，購物車已保留。請稍後重試或聯絡人工客服。", [
            { label: "重新送出", text: "確認送出" }, { label: "人工客服", text: "我要人工客服" },
          ]));
    }
    // 訂單送出前依最新已核准售價重新核對其他商品，避免過期購物車價格流入 CRM。
    for (const item of items) {
      if (!item.partner) continue;
      const product = publicCatalog.current().find(entry => entry.id === item.id);
      const retail = product && partnerRetail(product);
      const approvedPrice = Number(retail?.promotionPrice || retail?.price || 0);
      if (!product || !retail || retail.inquiryOnly === true || !Number.isFinite(approvedPrice) || approvedPrice <= 0) {
        checkout.step = "confirm";
        return reply(event.replyToken, flexCard("請重新確認商品", "有商品售價已更新或暫停訂購，請聯絡客服確認後再送出。", [{ label: "人工客服", text: "我要人工客服" }, { label: "取消", text: "取消" }]));
      }
      const updatedTotal = approvedPrice * item.qty;
      if (item.total !== updatedTotal) {
        item.total = updatedTotal;
        return reply(event.replyToken, orderSummary(state));
      }
    }
    // Keep the same ID on timeout/retry so CRM can reject duplicate writes.
    checkout.orderId ||= "XJW" + require("node:crypto").randomUUID();
    const { trialItem: localTrialItem, ...checkoutFields } = checkout;
    const payload = {
      userId: event.source.userId || "",
      cart: items,
      total: cartTotal(items),
      ...checkoutFields,
      orderType: checkout.trial ? "trial" : "purchase",
      campaignId: checkout.trial ? "guilu-drink-30-evergreen-trial" : "",
      createdAt: new Date().toISOString(),
    };

    checkout.sending = true;
    let result;
    try { result = await withLineLoadingIndicator(event, () => saveCRM(payload)); }
    catch { result = { ok: false, outcome: "unknown" }; }
    finally { checkout.sending = false; }
    if (!result.ok && result.outcome !== "not_sent") {
      checkout.crmUncertain = true;
      return reply(event.replyToken, trialCheckoutHoldReply(checkout));
    }
    if (!result.ok) {
      return reply(
        event.replyToken,
        flexCard(
          "訂單暫未送出",
          "尚未取得 CRM 成功接單確認，購物車與資料已保留。若剛剛已按過送出，請勿連續重按；可稍後重試或請人工客服查詢，避免重複訂購。",
          [
            { label: "再次送出", text: "確認送出" },
            { label: "人工客服", text: "我要人工客服" },
            { label: "取消", text: "取消" },
          ]
        )
      );
    }
    const orderId = result.orderId || result.order_id || "";
    state.checkout = null; // Trial success must not clear the independent retail cart.

    return reply(
      event.replyToken,
      flexCard(
        "訂單已送出",
        `${orderId ? `訂單編號：${orderId}\n` : ""}客服會確認商品、付款、配送與出貨順序。\n\n${finalNotice}`,
        [
          { label: "再次選購", text: "看產品" },
          { label: "人工客服", text: "我要人工客服" },
        ]
      )
    );
  }
}

// Only a one-to-one LINE chat with a specific user may own cart, checkout,
// merchant inquiry or trial state. Group/room and missing-ID events must not
// share the old global "anonymous" cart or reveal a private user's cart.
function isPrivateCustomerEvent(event) {
  return event?.source?.type === "user" &&
    typeof event.source.userId === "string" &&
    event.source.userId.trim().length > 0;
}
async function replyNonPrivateCustomerEvent(event) {
  if (!event?.replyToken) return false;
  return reply(event.replyToken, textMsg(
    "為保障個人訂單與聯絡資料安全，仙加味的試喝、選購與客服服務請透過官方 LINE 一對一聊天室詢問。請私訊官方 LINE 並重新輸入您的需求。"
  ));
}

async function handleLegacyPostback(event) {
  const state = getState(event.source.userId);
  const data = parsePB(event.postback?.data || "");

  if (data.action === "products") {
    schedulePublicCatalogRefresh();
    return reply(event.replyToken, productMenuReply());
  }
  if (data.action === "prices") return reply(event.replyToken, priceCarousel());
  if (data.action === "recommend") return reply(event.replyToken, recommendReply());
  if (data.action === "cart") return reply(event.replyToken, cartFlex(state));
  if (data.action === "checkout") return reply(event.replyToken, state.cart.length ? startCheckout(state) : cartFlex(state));
  if (data.action === "add" && trialCheckoutHold(state)) return reply(event.replyToken, trialCheckoutHoldReply(state.checkout));

  const product = getProduct(data.productId);
  if (data.action === "qty" && product) return reply(event.replyToken, qtyMenu(product));
  if (data.action === "usage" && product) return reply(event.replyToken, usageReply(product));
  if (data.action === "add" && product && data.qty > 0) {
    if (product.quoteOnly) return reply(event.replyToken, qtyMenu(product));
    addCart(state, product, data.qty);
    return reply(event.replyToken, cartFlex(state));
  }

  return reply(event.replyToken, textMsg("請重新選擇。", mainQuick()));
}

function detectWebsiteIntent(text) {
  const value = String(text || "").trim();
  if (!value) return "";
  if (value === "我從仙加味官網進來，想詢問產品、試喝、購買或合作。") return "products";
  if (value === "我從仙加味官網聯絡頁進來，想詢問產品、規格、使用方式或購買配送。") return "human";

  if (/試喝|體驗龜鹿飲/.test(value)) return "trial";
  if (/我看了產品整理|幫我比較產品|產品差異|規格比較|想請你幫我比較|哪一種比較適合|適合我的|我目前是/.test(value)) return "recommend";
  if (/官網套餐|套餐搭配|搭配組合|搭配方式|料理搭配|熱飲.*燉湯|燉湯.*調飲/.test(value)) return "combo";
  if (/官網怎麼使用|產品使用方式|想了解.*使用方式|怎麼使用頁/.test(value)) return "usage";
  if (/價格|售價|價錢|多少錢|活動方案|優惠/.test(value)) return "price";
  if (/官網品牌|品牌頁|萬華門市|想了解仙加味|四代傳承/.test(value)) return "brand";
  if (/官網FAQ|FAQ頁|常見問題|幾個問題想詢問/.test(value)) return "faq";
  if (/官網聯絡|聯絡頁|通路合作|診所|中藥店/.test(value)) return "human";
  if (/官網產品頁|網站看到產品|產品資訊|想了解產品/.test(value)) return "products";
  return "";
}

function isAfterSalesSupportRequest(text) {
  if (/^(?:(?:我)?(?:(?:想|要|想要|請幫我|請協助|需要)\s*)?(?:退貨|退款|退費|換貨|取消訂單|查訂單|查詢訂單|查出貨進度)|(?:我的)?訂單(?:進度|查詢|還沒收到))\s*[！!。？?]*$/.test(text)) return true;
  // Common complete after-sales questions, before any active form consumes them.
  // Match bounded requests only: do not infer a problem from contact/address
  // fields, ordinary shopping questions or a product's general return policy.
  const q=String(text||"").normalize("NFKC").trim().replace(/\s+/gu,"")
    .replace(/^(?:您好|你好)[，,、:：]?/u,"")
    .replace(/^(?:想請問|請問一下|請問|想問)[，,、:：]?/u,"")
    .replace(/[。！？!?]+$/u,"");
  const request="(?:(?:我想|我要|想要|想|要|需要|能否|可否|能不能|可不可以|可以)?(?:請)?(?:麻煩幫我|幫我|麻煩|協助)?)?";
  const ownOrder="(?:我的|我之前的|我原本的|這筆|這張|之前的|原本的)?訂單";
  const lookup=new RegExp("^"+request+"查(?:詢|看)?(?:一下)?(?:"+ownOrder+"(?:的)?(?:狀態|進度)?|出貨進度|配送進度)(?:嗎|呢)?$","u");
  const status=new RegExp("^"+ownOrder+"(?:的)?(?:目前|現在)?(?:怎麼|為什麼|何時|什麼時候)?(?:還沒收到(?:貨|商品)?|還沒有收到(?:貨|商品)?|尚未收到(?:貨|商品)?|還沒到(?:貨)?|還沒出貨|尚未出貨|出貨了|寄出了|已經出貨|到貨了|出貨|到貨|配送進度|出貨進度|處理進度|狀態)(?:嗎|呢)?$","u");
  const change=new RegExp("^"+request+"(?:怎麼|如何)?(?:退貨|退款|退費|換貨|取消"+ownOrder+")(?:[，,、]?(?:要怎麼處理|怎麼處理|如何處理|怎麼辦))?(?:嗎|呢)?$","u");
  const paid=/^(?:我)?(?:已經|已)?(?:付款|匯款|下單)(?:了)?[，,、]?(?:但是|但|卻|可是|怎麼)?(?:還沒收到(?:貨|商品)?|還沒有收到(?:貨|商品)?|尚未收到(?:貨|商品)?|沒有收到(?:貨|商品)?|還沒出貨)(?:嗎|呢)?$/u;
  const trialStatus=/^(?:我的|我申請的|已申請的|之前的|原本的)?(?:龜鹿飲(?:30cc)?(?:玻璃罐)?|免費)?試(?:喝|飲)(?:組|申請)?(?:目前|現在)?(?:怎麼|為什麼|何時|什麼時候)?(?:還沒|還沒有|尚未|沒有|未)(?:領到|收到|出貨|寄出|到貨)(?:嗎|呢)?$/u;
  return lookup.test(q)||status.test(q)||change.test(q)||paid.test(q)||trialStatus.test(q);
}

async function acknowledgeHumanSupport(event, state, text) {
  const now = Date.now();
  void supportTopics.record(event.webhookEventId, text);
  if (state.lastHumanWaitAt && now-state.lastHumanWaitAt<60*60*1000) return true;
  if (customerReceipts.enabled() && !await customerReceipts.claim("human_wait", event.source.userId)) return true;
  state.lastHumanWaitAt=now;
  return reply(event.replyToken,textMsg("您好，已收到您的訊息，將由專人接續回覆。"));
}

// Only use a verified single product selection for short follow-up questions.
// The state retains a product ID/time, never the customer's question or personal data.
function shortProductFollowup(text) {
  const raw=String(text || "").replace(/^(?:請問一下|請問|想問)[，、：:\s]*/u,"").replace(/[\s？?。！!]+$/u, "");
  const value=raw.replace(/^(?:那(?:這個|這款|個|款)?|這個|這款|它)(?:的)?/u, "").replace(/[呢嗎]$/u, "");
  if(raw!==value && /^(?:那|這個|這款|它)/u.test(raw) && /^(?:使用方式|食用方式)$/.test(value)) return "use";
  const intents={
    price:/^(?:錢|多少錢|價錢|價格|售價)$/,
    use:/^(?:吃|喝|用|泡|吃多少|喝多少|用多少|份量|用量|怎麼吃|怎麼喝|怎麼用|如何食用|怎麼泡|怎麼沖泡)$/,
    ingredients:/^(?:成[分份]|成[分份]是什麼|原料|有什麼成[分份]|有哪些成[分份])$/,
    storage:/^(?:保存|怎麼保存|如何保存|保存方式|開封後怎麼保存|開封後如何保存)$/,
    shipping:/^(?:多久出貨|幾天出貨|何時出貨|出貨要多久)$/,
    delivery:/^(?:寄|寄送|怎麼寄|運費|配送)$/,
    recipe:/^(?:煮|燉|怎麼煮|怎麼入湯|怎麼燉|如何料理|可以煮湯|可以一起煮|能跟湯一起煮)$/,
    buy:/^(?:買|訂購|怎麼買|如何購買|怎麼訂購|如何訂購)$/,
    amount:/^(?:多少|幾多)$/,
    trial:/^(?:可以試喝|能試喝|怎麼申請試喝)$/,
  };
  for (const [intent, pattern] of Object.entries(intents)) if(pattern.test(value)) return intent;
  return null;
}
function isShortServiceHint(text) {
  return /^(?:問|問一下|想問|請問|有問題|問題|想詢問|可以嗎|能不能|有嗎|如何|怎樣|什麼|怎麼|[？?]+)[！!。？?\s]*$/u.test(String(text||""));
}
function clearProductContext(state) {
  delete state.lastProductId;
  delete state.lastProductAt;
}
function rememberProductContext(state, product) {
  if (!product?.id || !getProduct(product.id)) return clearProductContext(state);
  state.lastProductId=product.id;
  state.lastProductAt=Date.now();
}
function drinkCapacityValues(text) {
  const compact = String(text || "").normalize("NFKC").replace(/\s+/gu,"");
  return [...new Set(Array.from(compact.matchAll(/(\d+(?:\.\d+)?)(?:cc|ml|毫升)(?![a-z])/giu), m => Number(m[1])))];
}
function ownProductMentions(text) {
  const value=String(text||"").normalize("NFKC").replace(/\s+/gu,"").replace(/龟鹿/g,"龜鹿");
  const capacities=drinkCapacityValues(value);
  return [
    /龜鹿膏/.test(value), /鹿茸粉/.test(value),
    capacities.includes(30) || /玻璃罐|玻璃瓶/.test(value) || /龜鹿飲30(?![\d.])/.test(value),
    capacities.includes(180) || /鋁袋/.test(value) || /龜鹿飲180(?![\d.])/.test(value)
  ].filter(Boolean).length;
}
function mixedOrUnspecifiedProduct(text) {
  const value=String(text||"").normalize("NFKC").replace(/\s+/gu,"").replace(/龟鹿/g,"龜鹿");
  const capacities=drinkCapacityValues(value);
  return ownProductMentions(value)>1 ||
    (capacities.length>1) ||
    (/龜鹿飲/.test(value) && !capacities.some(n=>n===30||n===180) && !/龜鹿飲(?:30|180)(?![\d.])|玻璃罐|玻璃瓶|鋁袋/u.test(value)) ||
    (ownProductMentions(value)>0 && /四珍寶|二珍寶|參仲四物飲|丹參茶|龜鹿活力飲|龜鹿膠|龜鹿湯塊/.test(value));
}
function rememberExplicitProduct(state,text) {
  if(state.checkout || state.businessInquiry || state.merchantOrderInquiry ||
     state.merchantQuickOrder || state.consumerCustomQuantityId || state.humanSupportPaused) return;
  if(ownProductMentions(text)===1&&!mixedOrUnspecifiedProduct(text)) rememberProductContext(state,detectProduct(text));
}
// Explicit non-purchase and human intents are not free-text order fields.
// Require a complete clause, not a substring such as "不用找客服".
function declinesOrderingRequest(text) {
  return /^(?:(?:我|請|麻煩|現在|暫時|先)\s*){0,3}(?:不要|不用|不需要|不想|不必|不打算)(?:再|先)?(?:下單|訂購|購買|結帳|試喝|試飲)(?:了)?[。！？!?]*$/u.test(String(text||"").normalize("NFKC").trim());
}

function explicitProductQuestion(text) {
  // Parse only an exact current product followed by a known, bounded question.
  // Common keyboard widths, units and punctuation must not lose product context.
  const q=String(text||"").normalize("NFKC").trim()
    .replace(/^(?:請問一下|想請問|請問|想問)[，、,：:\s]*/u,"").replace(/\s+/gu,"")
    .replace(/^龟鹿/u,"龜鹿").replace(/^龜鹿高/u,"龜鹿膏").replace(/^鹿容粉/u,"鹿茸粉");
  const match=/^(龜鹿膏|鹿茸粉|(?:龜鹿飲)?(?:30(?:cc|ml|毫升)(?:玻璃罐|玻璃瓶)?|180(?:cc|ml|毫升)(?:鋁袋)?)|玻璃罐|玻璃瓶|鋁袋)[，、,：:]*(?:的)?(.+)$/iu.exec(q);
  if(!match || mixedOrUnspecifiedProduct(q)) return null;
  const intent=shortProductFollowup(match[2]);
  if(!intent) return null;
  const name=match[1].toLowerCase();
  const id=name==="龜鹿膏"?"guilu-gao":name==="鹿茸粉"?"luerong-fen":
    /180(?:cc|ml|毫升)|鋁袋/u.test(name)?"guilu-drink-180":"guilu-drink-30";
  const selected=getProduct(id);
  return selected ? {intent,product:selected} : null;
}

function compoundCustomerQuestion(text) {
  // Bounded read-only questions only; do not interpret free-form order data,
  // health symptoms or after-sales text as commands.
  const q=String(text||"").normalize("NFKC").trim()
    .replace(/^(?:請問一下|想請問|請問|想問)[，、,：:\s]*/u,"")
    .replace(/\s+/gu,"").replace(/[。！？!?]+$/u,"");
  if(/^(?:試喝|試飲)(?:的)?(?:運費多少|運費|怎麼寄|配送費用|運費怎麼算)(?:呢|嗎)?$/u.test(q))
    return {kind:"trialFreight"};
  if(/^(?:運費多少|運費怎麼算|配送費用多少)(?:呢|嗎)?$/u.test(q))
    return {kind:"freight"};
  if(/^(?:想|要|可以|能)?(?:煮湯|燉湯)[，、,]?(?:也|還)?(?:可以|能)試喝(?:嗎|呢)?$/u.test(q))
    return {kind:"soupTrial"};
  const parts=q.split(/(?:以及|而且|和|跟|及|、|，|,|還有|也想|也要)/u);
  if(parts.length<2 || mixedOrUnspecifiedProduct(q)) return null;
  const first=explicitProductQuestion(parts.slice(0,-1).join("，"));
  const second=shortProductFollowup(parts[parts.length-1]);
  const supported=["storage","buy","ingredients","use","recipe","price","shipping"];
  if(first && supported.includes(first.intent) && supported.includes(second) && first.intent!==second)
    return {kind:"product",product:first.product,intents:[first.intent,second]};
  return null;
}
function compoundCustomerReply(question,state) {
  const human={label:"找客服",text:"找客服"};
  if(question.kind==="trialFreight") return trialCampaignReply();
  if(question.kind==="freight") return choiceCard("請選擇想了解的運費","試喝組與一般商品的配送條件不同，請先選擇。",[
    {label:"一般商品配送",text:"配送付款"},{label:"試喝組運費",text:"申請試喝"},human]);
  if(question.kind==="soupTrial") return choiceCard("料理搭配與試喝","您可以先了解料理搭配，也可以另外查看龜鹿飲30cc玻璃罐試喝組。",[
    {label:"料理搭配",text:"怎麼煮"},{label:"查看試喝組",text:"申請試喝"},human]);
  const p=question.product;
  rememberProductContext(state,p);
  const labels={storage:"保存方式",buy:"選擇購買數量",ingredients:"查看成分",use:"食用方式",recipe:"料理搭配",price:"商品價格",shipping:"出貨方式"};
  const storage=question.intents.includes("storage") && (p.storage||[]).join("。");
  const body=storage ? "保存方式："+storage+"。保存期限依包裝實際標示；無法由此判斷個別商品是否仍適合食用。\n\n其他選項請點選下方對應按鈕。" : "兩項都可查看，請先點選其中一項，再選另一項。";
  return choiceCard(p.displayName+"｜您想了解的內容",body,[
    ...question.intents.map(intent=>({label:labels[intent],text:"商品問答｜"+p.id+"｜"+intent})),human]);
}

function amountChoiceCard(product) {
  return choiceCard((product?product.displayName+"｜":"")+"您想問哪一種？","請點選想了解的內容：價格或建議食用份量。",[
    {label:"看價格",text:product?"商品問答｜"+product.id+"｜price":"價格"},{label:"看食用份量",text:product?"商品問答｜"+product.id+"｜use":"怎麼吃"},{label:"找客服",text:"找客服"}]);
}
function deliveryChoiceCard(product) {
  return choiceCard((product?product.displayName+"｜":"")+"您想了解寄送哪一項？","請選擇配送、付款或出貨時間。實際運費與到貨時間由客服依訂單確認。",[
    {label:"配送與付款",text:"配送付款"},{label:"了解出貨時間",text:product?"商品問答｜"+product.id+"｜shipping":"多久出貨"},{label:"找客服",text:"找客服"}]);
}
function productFollowupCard(intent,product) {
  if(intent==="amount") return amountChoiceCard(product);
  if(intent==="delivery") return deliveryChoiceCard(product);
  if(intent==="price") return {type:"flex",altText:product.displayName,contents:productBubble(product)};
  if(intent==="use") return usageReply(product);
  if(intent==="buy") return qtyMenu(product); // read-only selection, not a cart write or order.
  if(intent==="trial") return trialCampaignReply(); // existing offer and eligibility flow only.
  if(intent==="recipe") {
    const result=product.id==="guilu-gao" ? websiteUsageReply("龜鹿膏可以跟湯一起煮嗎") : null;
    if(result) return websiteUsageCard(result);
    return choiceCard(product.displayName+"｜料理與使用","各商品用法不同，請先看原本核准使用方式或官網家常食譜，不將其他商品用量套用到這款。",[
      {label:"看商品用法",text:"使用方式｜"+product.id},{label:"家常料理",uri:absoluteUrl("recipes.html")},{label:"人工客服",text:"我要人工客服"}]);
  }
  const detail=intent==="ingredients" ? (product.ingredients || []).join("、") :
    intent==="storage" ? (product.storage || []).join("。") : orderNoticeForProduct(product);
  const title={ingredients:"成分",storage:"保存方式",shipping:"出貨方式"}[intent];
  return choiceCard(product.displayName+"｜"+title,(detail||"目前詳細資訊請以商品包裝或客服確認為準。")+
    (intent==="storage"?"。保存期限依包裝實際標示；無法由此判斷個別商品是否仍適合食用。":""),[
    {label:"看商品用法",text:"使用方式｜"+product.id},{label:"查看商品",text:"產品詳情｜"+product.id},
    {label:"人工客服",text:"我要人工客服"}]);
}

// A read-only, bounded search of existing approved products and navigation categories.
// The search query is not stored, echoed, or sent to another service.
function urgentCustomerReply(){
  return textMsg("若您現在出現胸悶、胸痛、呼吸不順或困難、喉嚨腫脹、意識不清、大量出血等急迫症狀，請立即撥打 119 或前往急診，不要等待 LINE 訊息回覆。如正在食用商品，請先停止食用。");
}
function customerSearchRequest(value){
  const text=String(value||"").normalize("NFKC").trim().replace(/[。！？!?]+$/u,"");
  if(/^(?:搜尋商品與問答|搜尋商品|搜尋問答|搜尋|查找商品|找商品|商品快選)$/u.test(text))return {query:""};
  const query=/^(?:搜尋商品|搜尋問答|搜尋|查找商品)(?:[\s:｜|]*)(.*)$/u.exec(text);
  if(query)return {query:query[1].trim().slice(0,80)};
  // Preserve direct single-SKU selection for valid capacities; conflicting/unknown
  // standalone specifications use the existing precise catalog search, not a guess.
  // Only bounded product questions qualify, so free-form addresses and order fields
  // are not reinterpreted as queries. A selected SKU still opens its usual card.
  const direct=text.replace(/\s+/gu,"").replace(/^龟鹿/u,"龜鹿").match(
    /^(?:(?:您好|你好)[，,、:：]?)?(?:(?:請問一下|想請問|請問|想問|我想問)[，,、:：]?)?(龜鹿飲)?(\d+(?:\.\d+)?)(?:cc|ml|毫升)(玻璃罐|玻璃瓶|鋁袋)?(?:的)?(容量|規格|價格|價錢|多少錢|售價|保存|保存方式|如何保存|怎麼保存|成[分份]|原料|份量|怎麼吃|怎麼喝|怎麼買|怎麼用|使用方式|食用方式|運費|出貨|有嗎|有沒有)?(?:嗎|呢)?$/iu);
  if(direct) {
    const size=Number(direct[2]), pack=direct[3]||"";
    const id=size===30 && pack!=="鋁袋" ? "guilu-drink-30" :
      size===180 && !/玻璃/.test(pack) ? "guilu-drink-180" : "";
    if(!id || !direct[4] || /^(容量|規格|有嗎|有沒有)$/.test(direct[4])) {
      return {query:(direct[1]||"")+direct[2]+"cc"+pack,...(id?{directProductId:id}:{})};
    }
  }
  // These exact short fragments are not complete product names.
  if(/^(?:龜鹿|龟鹿|鹿茸|鹿容|丹參|珍寶)$/u.test(text))return {query:text};
  return null;
}
function customerSearchReply(request){
  const query=String(request?.query||"").trim();
  const navigation=[{label:"看全部商品",text:"看產品"},{label:"再搜尋",text:"搜尋商品與問答"},{label:"找客服",text:"找客服"}];
  if(!query)return choiceCard("仙加味｜搜尋商品與問答","直接點選下方項目，或輸入「搜尋 龜鹿」「搜尋 保存」「搜尋 價格」等關鍵字。不必輸入完整句子。",[
    {label:"看全部商品",text:"看產品"},{label:"商品怎麼選",text:"幫我推薦"},{label:"常見問題",text:"常見問題"},{label:"價格、訂購與試喝",text:"訂購與試喝"},{label:"找客服",text:"找客服"}]);
  const norm=value=>String(value||"").normalize("NFKC").toLowerCase().replace(/[\s、，,。:：／/()（）-]/gu,"").replace(/龟鹿/g,"龜鹿").replace(/鹿容/g,"鹿茸").replace(/龜鹿高/g,"龜鹿膏").replace(/成份/g,"成分").replace(/(\d+(?:\.\d+)?)(?:毫升|ml|cc)/gu,"$1cc");
  const keyword=norm(query);
  if(!keyword)return choiceCard("仙加味｜搜尋商品與問答","請輸入商品名稱或關鍵字，例如「搜尋 龜鹿」。",navigation);
  // Extract complete numeric capacities from approved package names and specs.
  // Never infer 30cc from 130cc, or mix other SKU sizes when an exact size is given.
  const capacities=value=>Array.from(norm(value).matchAll(/(\d+(?:\.\d+)?)cc(?![a-z])/gu),m=>Number(m[1]));
  const requested=[...new Set(capacities(keyword))];
  if(/^\d+(?:\.\d+)?$/u.test(keyword)||requested.length>1)return choiceCard("仙加味｜請確認搜尋規格",
    "請輸入一種完整商品名稱或容量，例如「搜尋 龜鹿飲180cc」；再點選符合的商品。",navigation);
  const capacity=requested.length===1?requested[0]:null;
  const qualifier=capacity===null?keyword:keyword.replace(/\d+(?:\.\d+)?cc(?![a-z])/gu,"");
  const matches=(terms,needle=keyword)=>terms.some(term=>{const t=norm(term);return t&&needle&&(t.includes(needle)||(t.length>=2&&needle.includes(t)));});
  const topicOnly=/^(?:的)?(?:容量|規格|價格|價錢|多少錢|保存|保存方式|如何保存|怎麼保存|成分|原料|份量|如何食用|怎麼吃|怎麼喝|怎麼買|如何購買|訂購|運費|出貨|使用方式|食用方式|推薦|比較)$/u;
  const containers=Array.from(qualifier.matchAll(/玻璃罐|玻璃瓶|鋁袋/gu),m=>m[0]);
  const productMatches=(searchTerms,specTerms)=>capacity===null?matches(searchTerms):
    specTerms.some(term=>capacities(term).includes(capacity)) &&
    containers.every(container=>specTerms.some(term=>norm(term).includes(container))) &&
    (!qualifier||topicOnly.test(qualifier)||matches(searchTerms,qualifier));
  const ownAliases={"guilu-gao":["龜鹿膏"],"guilu-drink-30":["龜鹿飲","30cc","玻璃罐","玻璃瓶"],"guilu-drink-180":["龜鹿飲","180cc","鋁袋"],"luerong-fen":["鹿茸","鹿茸粉"]};
  const own=DATA.products.filter(product=>product?.id&&product?.name);
  const actions=[];
  for(const p of own){
    const specTerms=[p.name,p.displayName,p.spec,p.size,...(ownAliases[p.id]||[])];
    if(productMatches([...specTerms,...(Array.isArray(p.ingredients)?p.ingredients:[])],specTerms))actions.push({label:String(p.displayName||p.name).slice(0,20),text:"產品詳情｜"+p.id});
  }
  const coreIds=new Set(own.map(p=>p.id));
  for(const p of publicCatalog.current())if(!coreIds.has(p.id)&&productMatches([p.name,p.specification],[p.name,p.specification]))actions.push({label:String(p.name).slice(0,20),text:"詢問商品｜"+p.id});
  if(capacity!==null&&!actions.length)return choiceCard("仙加味｜暫無相符項目",
    "找不到符合這個容量及商品條件的品項，請確認規格或改用完整商品名稱搜尋。",navigation);
  const topics=[
    ["商品怎麼選","幫我推薦",["怎麼選","選","推薦","比較","差別","規格"]],
    ["查看食用方式","怎麼吃",["吃","食用","喝","用","沖泡","份量"]],
    ["查看成分","成分",["成分","原料","配方"]],
    ["保存方式","保存",["保存","冷藏","開封"]],
    ["料理搭配","怎麼煮",["料理","煮","燉","湯"]],
    ["價格與優惠","FAQ｜價格與優惠",["錢","價","價格","優惠","多少錢","售價"]],
    ["配送與付款","FAQ｜配送與付款",["寄","配送","物流","運費","出貨","付款"]],
    ["試喝與訂購","訂購與試喝",["試喝","試飲","買","訂購","下單"]],
    ["訂單與售後","客服｜訂單與配送",["訂單","售後","退款","退貨","換貨"]],
  ];
  for(const [label,text,terms] of topics)if(matches(terms))actions.push({label,text});
  const selected=actions.slice(0,6);
  return choiceCard(selected.length?"仙加味｜搜尋結果":"仙加味｜暫無相符項目",selected.length
    ?"點選最接近的項目即可查看。若不確定，可以再搜尋或找人工客服。"
    :"找不到相符項目，可嘗試短一點的關鍵字（例如：龜鹿、保存、價格），或直接找人工客服。",[...selected,...navigation]);
}

async function handleMessage(event) {
  if (event.message.type !== "text") {
    // Photos and other media are often sent for a human to review. Do not spam
    // the conversation with the same generic text for every attachment.
    return true;
  }

  const sourceAttribution = require("./line-source-attribution");
  const incomingText = sanitizeUserText(event.message.text, 500);
  let text = sourceAttribution.normalizeProductEntry(sourceAttribution.normalizeBusinessEntry(incomingText));
  // Use the same exact human-support commands as the owner alert middleware.
  // Route them before any checkout, quantity, or merchant form consumes text.
  if (/^(?:(?:我要)?(?:人工客服|客服協助|聯絡客服|找客服)|客服|官方客服留言)$/.test(text)) text = "人工客服";
  if (/^(?:營業人資訊|商行資訊|統編|統一編號)[？?]?$/.test(text)) {
    return reply(event.replyToken, textMsg("仙加味商行｜統一編號：00702569。商品與交易事項請在此對話洽詢仙加味官方 LINE（@762jybnm）。"));
  }
  const supportTopic = /^客服｜(商品與用法|價格與優惠|訂單與配送|商家合作)$/.exec(text);
  const serviceReply = serviceInquiryReply(text);
  if (serviceReply) return reply(event.replyToken, flexCard("仙加味｜門市與商品諮詢", serviceReply, [
    {label:"看產品",text:"看產品"},
    {label:"訂購與試喝",text:"訂購與試喝"},
    {label:"常見問題",text:"常見問題"},
    {label:"找客服",text:"找客服"},
  ]));

  // Acknowledgements and small talk are not product inquiries. Let the owner
  // continue the conversation without repeating the full welcome/product menu.
  if (/^(?:謝謝|謝謝你|感謝|感謝你|多謝|不客氣|辛苦了|好的|好喔|好哦|收到|了解|嗯嗯|哈哈|哈哈哈|掰掰|再見|晚安|早安)[！!。．~～\s]*$/.test(text)) return true;
  const state = getState(event.source.userId);

  // Medical urgency, possible adverse reactions and food quality precede all
  // product, trial, search, checkout and merchant/form routes. No diagnosis,
  // order mutation, sensitive-content push, or recommendation here.
  const pauseSafetyInquiry=()=>{
    clearProductContext(state);
    if(state.checkout || state.businessInquiry || state.merchantOrderInquiry || state.merchantQuickOrder)
      state.humanSupportPaused=true;
    if(state.consumerCustomQuantityId) state.safetyQuantityPaused=true;
  };
  if (isEmergencyHealthQuestion(text)) {
    pauseSafetyInquiry();
    return reply(event.replyToken,urgentCustomerReply());
  }
  if (isFoodAdverseQuestion(text)) {
    pauseSafetyInquiry();
    return reply(event.replyToken,textMsg("若食用後出現身體不適，請先停止食用，並儘速向醫療專業人員尋求協助。若症狀嚴重、胸悶、喉嚨腫脹或呼吸困難，請立即撥打 119 或前往急診。仙加味不會自行判斷不適原因。若需協助確認商品或批次，可聯絡人工客服。",[{label:"找客服",text:"找客服"}]));
  }
  if (isFoodQualityQuestion(text)) {
    pauseSafetyInquiry();
    return reply(event.replyToken,textMsg("若懷疑食品有發霉、異味、變質或包裝破損等情形，請先不要食用，也不要只去除發霉部位或加熱後繼續食用。可保留包裝、批號或效期照片，請人工客服協助確認。若已食用且出現不適，請儘速就醫。",[{label:"找客服",text:"找客服"}]));
  }
  if (ownerAlert.isMixedHumanSupportRequest(text)) text = "人工客服";
  if (declinesOrderingRequest(text)) {
    clearProductContext(state);
    delete state.consumerCustomQuantityId;
    delete state.safetyQuantityPaused;
    const resume = state.checkout ? {label:"繼續原填寫",text:"繼續填寫",cancel:"取消"}
      : state.merchantOrderInquiry ? {label:"繼續原填寫",text:"繼續商家採購",cancel:"取消商家採購"}
      : state.businessInquiry ? {label:"繼續原填寫",text:"繼續合作洽談",cancel:"取消合作洽談"}
      : state.merchantQuickOrder ? {label:"查看原採購清單",text:"商採清單",cancel:"取消商採快捷"} : null;
    if (resume) state.humanSupportPaused = true;
    if (state.checkout?.crmUncertain && state.checkout?.trial) {
      return reply(event.replyToken, trialCheckoutHoldReply(state.checkout));
    }
    if(state.checkout?.sending || state.merchantQuickOrder?.sending) return reply(event.replyToken,textMsg("需求正在確認中，請勿重複送出。"));
    return reply(event.replyToken,choiceCard("好的，先不進行這次申請或訂購",
      resume ? "原本的填寫資料已保留，不會因這則訊息新增訂購。若要取消原填寫或稍後繼續，請選擇下方按鈕。" : "不會因這則訊息新增訂購。若有其他問題，可以直接留言或找客服。",[
        ...(resume ? [{label:resume.label,text:resume.text},{label:"取消這次填寫",text:resume.cancel}] : []),
        {label:"找客服",text:"找客服"}]));
  }
  // Do not consume a subsequent bare number after a food-safety interruption.
  // Keep the unfinished selection until the user explicitly opens the quantity menu,
  // cancels, or requests human support. The existing selection menu remains authoritative.
  if(state.safetyQuantityPaused) {
    if(!state.consumerCustomQuantityId || text==="選擇數量｜"+state.consumerCustomQuantityId || text==="取消自訂數量" || text==="人工客服" || supportTopic || isAfterSalesSupportRequest(text)) {
      delete state.safetyQuantityPaused;
    } else {
      return reply(event.replyToken,choiceCard("數量填寫暫停","原選擇已保留，未加入購物車。若要重新選擇數量，請點選下方按鈕，也可以找人工客服。",[
        {label:"重新選擇數量",text:"選擇數量｜"+state.consumerCustomQuantityId},
        {label:"取消自訂數量",text:"取消自訂數量"},{label:"找客服",text:"找客服"}]));
    }
  }
  // Any new topic, form, or menu invalidates the old conversational product.
  // Only a short, exact follow-up may retain it.
  const followup = shortProductFollowup(text);
  const explicitQuestion = explicitProductQuestion(text);
  const searchRequest = customerSearchRequest(text);
  const compoundQuestion = compoundCustomerQuestion(text);
  if (!followup || state.checkout || state.businessInquiry || state.merchantOrderInquiry ||
      state.merchantQuickOrder || state.consumerCustomQuantityId || state.humanSupportPaused) clearProductContext(state);
  // Selecting another menu abandons only the unfinished custom quantity.
  // Never let a later bare number silently act on a product the user left.
  if (state.consumerCustomQuantityId && !sourceAttribution.isCheckoutWebsitePrefill(incomingText) &&
      /^(?:(?:FAQ｜|問答｜|使用方式｜|選擇數量｜).+|訂購與試喝|看產品|查看產品|看商品|產品|購物車|查看購物車|購買清單|查看購買清單|商家合作|幫我推薦|搭配組合|怎麼使用|使用方式|食用方式|產品怎麼用|常見問題|FAQ|問題整理|我要人工客服|人工客服|客服|官方客服留言)$/.test(text)) {
    delete state.consumerCustomQuantityId;
  }
  if (text === "訂購與試喝") return reply(event.replyToken, purchaseServiceReply(state));
  if (state.checkout && text === "商家合作") {
    const hold = trialCheckoutHold(state);
    if (hold) return reply(event.replyToken, trialCheckoutHoldReply(hold));
    return reply(event.replyToken, textMsg("目前仍有試喝或選購資料正在填寫。請先完成或取消，再開始商家合作；原購買清單會保留。", [
      { label: "取消這次填寫", text: "取消" }, { label: "人工客服", text: "我要人工客服" },
    ]));
  }
  // Contact shortcuts must remain available even during an active order or merchant form.
  const supportResume = state.checkout ? {label:"繼續原填寫",text:"繼續填寫",cancel:"取消"}
    : state.merchantOrderInquiry ? {label:"繼續原填寫",text:"繼續商家採購",cancel:"取消商家採購"}
    : state.businessInquiry ? {label:"繼續原填寫",text:"繼續合作洽談",cancel:"取消合作洽談"}
    : state.merchantQuickOrder ? {label:"查看原採購清單",text:"商採清單",cancel:"取消商採快捷"} : null;
  if (supportTopic || /^(我要人工客服|人工客服|客服|客服分類|聯絡我們|聯絡業務|業務聯絡|業務LINE|請業務聯絡我|請業務回覆|官方客服留言)$/.test(text)) {
    if (supportTopic || /^(我要人工客服|人工客服|客服|客服分類|官方客服留言)$/.test(text)) {
      if (supportResume) state.humanSupportPaused = true;
      if (supportTopic) delete state.consumerCustomQuantityId;
    }
    if ((supportTopic || /^(我要人工客服|人工客服|客服|客服分類|官方客服留言)$/.test(text)) && state.checkout?.crmUncertain && state.checkout?.trial) {
      return reply(event.replyToken, textMsg(`請在此對話留言，由仙加味客服查詢試喝申請編號：${state.checkout.orderId}。尚未確認收件前，請勿再次送出或重複付款。`));
    }
    if (supportTopic) {
      const prompts = {
        "商品與用法": "請直接留言商品名稱，以及想了解的規格、成分、保存或使用方式。",
        "價格與優惠": "請直接留言想了解的商品與數量，專人將協助確認價格及適用優惠。",
        "訂單與配送": "請直接留言想查詢的訂單編號（如有）或配送問題，無須重新下單。",
        "商家合作": "請直接留言商家名稱及希望合作的方式，例如批發、採購或通路合作。",
      };
      const shortcuts = {
        "商品與用法": [{label:"看產品",text:"看產品"},{label:"看使用方式",text:"使用方式"},{label:"常見問題",text:"常見問題"}],
        "價格與優惠": [{label:"查看價格方案",text:"價格方案"}],
        "訂單與配送": [{label:"查看配送付款",text:"配送付款"},{label:"查看購買清單",text:"查看購買清單"}],
        "商家合作": [{label:"商家合作申請",text:"商家合作"},{label:"聯絡業務",text:"聯絡業務"}],
      };
      const actions = supportResume ? [{label:supportResume.label,text:supportResume.text}] : shortcuts[supportTopic[1]];
      return reply(event.replyToken, flexCard("仙加味｜"+supportTopic[1], prompts[supportTopic[1]]+"\n我們將由專人接續回覆。", [
        ...actions, {label:"返回客服分類",text:"客服分類"},
      ]));
    }
    if (/^(我要人工客服|人工客服|客服|客服分類|官方客服留言)$/.test(text)) {
      // Explicit human support stays in this conversation. The first tap
      // is the handoff; category buttons clarify what help is needed.
      return reply(event.replyToken, flexCard("仙加味｜人工客服",
        "您好，請選擇您想詢問的項目，也可以直接在此對話留言。我們將由專人接續回覆。", [
        {label:"商品與使用方式",text:"客服｜商品與用法"},
        {label:"價格與優惠",text:"客服｜價格與優惠"},
        {label:"訂單與配送",text:"客服｜訂單與配送"},
        {label:"商家合作",text:"客服｜商家合作"},
        ...(supportResume ? [{label:supportResume.label,text:supportResume.text}] : []),
      ]));
    }
    if (/^(聯絡業務|業務聯絡|業務LINE)$/.test(text)) {
      return reply(event.replyToken, flexCard("仙加味｜聯絡業務", "批發採購、合作洽談與大量訂購可聯絡業務；報價及正式訂單仍由專人確認。", [{label:"加入業務 LINE",uri:"https://line.me/ti/p/gpgcEZ0HHE"},{label:"官方客服",text:"官方客服留言"}]));
    }
    if (/^(請業務聯絡我|請業務回覆)$/.test(text)) {
      return reply(event.replyToken, textMsg("請在官方 LINE 留下稱呼、聯絡方式與需求，業務人員將接續處理。", mainQuick()));
    }
    return reply(event.replyToken, flexCard("仙加味｜聯絡我們", "商品、訂單及配送請透過官方 LINE；批發及合作亦可聯絡業務。", [{label:"官方 LINE 客服",text:"官方客服留言"},{label:"聯絡業務",uri:"https://line.me/ti/p/gpgcEZ0HHE"},{label:"請業務聯絡我",text:"請業務聯絡我"},{label:"看產品",text:"看產品"}]));
  }
  // A person asking for support can leave a message without it being saved
  // as an address, name or merchant data. Resume only by its visible button.
  if (state.humanSupportPaused) {
    if (!supportResume || text === supportResume.text || text === supportResume.cancel) delete state.humanSupportPaused;
    else return true;
  }
  // Never consume an explicit after-sales request as the next field of an active form.
  if (isAfterSalesSupportRequest(text)) {
    // A follow-up explanation (or bare number) is a service message, not the
    // next address, contact, or quantity field. Keep submitted/held orders intact.
    delete state.consumerCustomQuantityId;
    if (supportResume) {
      state.humanSupportPaused = true;
      void supportTopics.record(event.webhookEventId, text);
      if (state.checkout?.crmUncertain && state.checkout?.trial) {
        return reply(event.replyToken, trialCheckoutHoldReply(state.checkout));
      }
      state.lastHumanWaitAt = Date.now();
      return reply(event.replyToken, choiceCard("仙加味｜訂單與配送",
        "已收到您的售後詢問，原本的填寫資料已保留。請直接在此對話留言說明需求，將由專人接續回覆。若要繼續原本的填寫，請點下方按鈕。", [
          {label:supportResume.label,text:supportResume.text},
          {label:"查看客服分類",text:"客服分類"},
        ]));
    }
    return acknowledgeHumanSupport(event, state, text);
  }
  // Short questions and old question buttons must not become a name, address,
  // merchant detail, quantity or order confirmation in an active form.
  const questionAction = /^商品問答｜([a-z0-9_-]+)｜(price|use|ingredients|storage|shipping|recipe|buy)$/u.exec(text);
  // Preserve the existing exact, read-only recipe shortcut during an active form.
  if ((supportResume || state.consumerCustomQuantityId) && (sourceAttribution.isCheckoutWebsitePrefill(incomingText) ||
      followup || questionAction || searchRequest || compoundQuestion || isShortServiceHint(text) ||
      (explicitQuestion && (explicitQuestion.intent!=="recipe" || !websiteUsageReply(text,{inForm:true}))))) {
    if(searchRequest && isEmergencyHealthQuestion(text)) return reply(event.replyToken,urgentCustomerReply());
    const hold=trialCheckoutHold(state);
    if(hold) return reply(event.replyToken,trialCheckoutHoldReply(hold));
    if(state.checkout?.sending || state.merchantQuickOrder?.sending) return reply(event.replyToken,textMsg("需求正在確認中，請勿重複送出。"));
    const resume=supportResume || {label:"返回數量選單",text:"選擇數量｜"+state.consumerCustomQuantityId,cancel:"取消自訂數量"};
    return reply(event.replyToken,choiceCard("目前仍在填寫資料","原資料已保留。若要繼續請點選下方按鈕；其他問題可先找客服。",[
      {label:resume.label,text:resume.text},{label:"找客服",text:"找客服"},{label:"取消這次填寫",text:resume.cancel}]));
  }
  // A broad website inquiry has not chosen a specific service. Keep it on
  // a single navigation card; neither an order nor trial form has started.
  if (text === "我從仙加味官網進來，想詢問產品、試喝、購買或合作。") {
    return reply(event.replyToken,choiceCard("仙加味｜請選擇服務","您可以點選想了解的項目，也可以直接在官方 LINE 留言。",[
      {label:"看產品",text:"看產品"},{label:"幫我推薦",text:"幫我推薦"},
      {label:"訂購與試喝",text:"訂購與試喝"},{label:"商家合作",text:"商家合作"},{label:"找客服",text:"找客服"}]));
  }
  if (text === "我看了常見問題，還有問題想詢問。") {
    return reply(event.replyToken,choiceCard("仙加味｜還有問題想詢問","您可以直接找客服留言，也可以繼續搜尋商品和問答。",[
      {label:"找客服",text:"找客服"},{label:"搜尋商品與問答",text:"搜尋商品與問答"},{label:"常見問題",text:"常見問題"}]));
  }
  // Exact compound questions are read-only and cannot consume form fields.
  if(compoundQuestion && !isEmergencyHealthQuestion(text) && !isSensitiveHealthQuestion(text) && !isExplicitDoctorReferralRequest(text)) {
    return reply(event.replyToken,compoundCustomerReply(compoundQuestion,state));
  }
  if(questionAction) {
    const product=getProduct(questionAction[1]);
    if(product) {
      rememberProductContext(state,product);
      return reply(event.replyToken,productFollowupCard(questionAction[2],product));
    }
    return reply(event.replyToken,productMenuReply());
  }
  // Exact recipe shortcuts are read-only even while a form is waiting for free text.
  // Match no mixed order/health requests; normal form and safety handling stay intact.
  if (state.checkout || state.businessInquiry || state.merchantOrderInquiry ||
      state.merchantQuickOrder || state.consumerCustomQuantityId) {
    const recipeDuringForm = websiteUsageReply(text, { inForm: true });
    if (recipeDuringForm) return reply(event.replyToken, websiteUsageCard(recipeDuringForm, true));
  }
  // 合作資格由管理端核准的 LINE userId 白名單控制，未核准者不得進入快捷採購。
  // 以環境變數配置，不將商家身分或合作價公開寫入 GitHub。
  const approvedMerchantIds = new Set(String(process.env.XJW_APPROVED_MERCHANT_LINE_IDS || "").split(",").map(v => v.trim()).filter(Boolean));
  const isApprovedMerchant = Boolean(event.source.userId && approvedMerchantIds.has(event.source.userId));
  const merchantProducts = () => DATA.products.filter(p => p && p.id && p.name).slice(0, 12);
  const merchantItemButtons = () => merchantProducts().map(p => ({label:String(p.displayName || p.name).slice(0,20),text:"商採商品｜"+p.id})).concat([{label:"查看清單",text:"商採清單"},{label:"取消",text:"取消商採快捷"}]);
  const quickStart = /^(商家合作|合作洽談|批發合作|商家下單|商家採購|批發下單|商家訂貨|批發訂貨)$/.test(text);
  if (isApprovedMerchant && state.merchantQuickOrder?.sending &&
      (quickStart || text === "取消商採快捷" || /^商採/.test(text))) {
    return reply(event.replyToken, textMsg("採購詢價正在確認中，請勿重複送出。"));
  }
  if (text === "取消商採快捷") {
    delete state.merchantQuickOrder;
    return reply(event.replyToken,textMsg("已取消本次商家快捷採購。",mainQuick()));
  }
  if (isApprovedMerchant && quickStart) {
    delete state.businessInquiry;
    delete state.merchantOrderInquiry;
    state.merchantQuickOrder = {items:[]};
    return reply(event.replyToken, choiceCard("仙加味｜合作商家快捷採購", "先選商品和數量，再查看清單並確認送出。報價、供貨及配送由專人確認，詢價不代表訂單成立。", merchantItemButtons()));
  }
  const quickConfirm = /^商採確認送出(?:｜([a-f0-9-]{36}))?$/.exec(text);
  if (isApprovedMerchant && quickConfirm && !state.merchantQuickOrder) {
    return reply(event.replyToken, textMsg("這張採購確認卡已結束。如需新詢價，請重新輸入「商家採購」。"));
  }
  if (isApprovedMerchant && state.merchantQuickOrder) {
    const chosen = text.match(/^商採商品｜([a-zA-Z0-9_-]+)$/);
    if (chosen) {
      const p = merchantProducts().find(v => v.id === chosen[1]);
      if (!p) return reply(event.replyToken,choiceCard("選擇採購商品", "此商品暫不提供快捷採購，請重新選擇。",merchantItemButtons()));
      state.merchantQuickOrder.selectedId = p.id;
      delete state.merchantQuickOrder.awaitingCustomQuantity;
      return reply(event.replyToken,choiceCard("選擇採購數量", "請選擇「"+(p.displayName||p.name)+"」的採購數量：", [1,5,10,20,50].map(q=>({label:q+" "+orderUnit(p),text:"商採數量｜"+q})).concat([{label:"其他數量",text:"商採其他數量"},{label:"返回商品",text:"商採選商品"}])));
    }
    if (text === "商採其他數量") { state.merchantQuickOrder.awaitingCustomQuantity = true; return reply(event.replyToken,choiceCard("輸入採購數量", "請直接輸入需要的數量，例如「80」。不用輸入其他文字，最多 9999。",[{label:"返回數量選單",text:"商採返回數量"},{label:"取消",text:"取消商採快捷"}])); }
    if (text === "商採返回數量" && state.merchantQuickOrder.selectedId) { state.merchantQuickOrder.awaitingCustomQuantity = false; const p=merchantProducts().find(v=>v.id===state.merchantQuickOrder.selectedId); return reply(event.replyToken,choiceCard("選擇採購數量", "請選擇「"+(p?.displayName||p?.name||"商品")+"」的數量：",[1,5,10,20,50].map(q=>({label:q+" "+(p?.unit||"件"),text:"商採數量｜"+q})).concat([{label:"其他數量",text:"商採其他數量"},{label:"返回商品",text:"商採選商品"}]))); }
    const customQty = state.merchantQuickOrder.awaitingCustomQuantity && /^[1-9][0-9]{0,3}$/.test(text) ? text : null;
    if (state.merchantQuickOrder.awaitingCustomQuantity && !customQty && !text.startsWith("商採")) return reply(event.replyToken,choiceCard("輸入採購數量", "請直接輸入 1～9999 的數字，例如「80」。",[{label:"返回數量選單",text:"商採返回數量"},{label:"取消",text:"取消商採快捷"}]));
    const quantity = customQty ? [customQty,customQty] : text.match(/^商採數量｜([1-9][0-9]{0,3})$/);
    if (quantity && state.merchantQuickOrder.selectedId) {
      const p = merchantProducts().find(v=>v.id===state.merchantQuickOrder.selectedId);
      if (!p) return reply(event.replyToken,choiceCard("選擇採購商品", "商品資料已變動，請重新選擇。",merchantItemButtons()));
      const qty = Number(quantity[1]);
      const existing=state.merchantQuickOrder.items.find(v=>v.id===p.id);
      if(existing) existing.qty+=qty; else state.merchantQuickOrder.items.push({id:p.id,name:p.displayName||p.name,qty,unit:orderUnit(p)});
      delete state.merchantQuickOrder.reviewId;
      delete state.merchantQuickOrder.selectedId;
      delete state.merchantQuickOrder.awaitingCustomQuantity;
      return reply(event.replyToken,choiceCard("已加入採購清單", "已加入 "+p.name+" × "+qty+"。可繼續選商品或查看清單。",[{label:"繼續選商品",text:"商採選商品"},{label:"查看清單",text:"商採清單"},{label:"取消",text:"取消商採快捷"}]));
    }
    if (text === "商採選商品") return reply(event.replyToken,choiceCard("選擇採購商品", "請選擇下一項商品。",merchantItemButtons()));
    if (text === "商採清單" || quickConfirm) {
      const draft = state.merchantQuickOrder;
      const { items } = draft;
      if (!items.length) return reply(event.replyToken, choiceCard("選擇採購商品", "採購清單目前沒有商品。", merchantItemButtons()));
      const lines = items.map((item, index) => (index + 1) + ". " + item.name + " × " + item.qty + " " + item.unit);
      if (!quickConfirm?.[1] || quickConfirm[1] !== draft.reviewId) {
        draft.reviewId ||= require("node:crypto").randomUUID();
        return reply(event.replyToken, choiceCard("仙加味｜商家採購清單",
          [quickConfirm ? "請核對這份最新清單，再確認送出。" : "請確認以下商品及數量。", ...lines, "", "送出僅代表詢價，尚未成立正式訂單。"].join("\n"),
          [{ label: "確認送出", text: "商採確認送出｜" + draft.reviewId }, { label: "繼續加購", text: "商採選商品" }, { label: "取消", text: "取消商採快捷" }], false));
      }

      const summary = ["【已核准商家採購詢價】", "LINE userId：" + event.source.userId, ...lines].join("\n");
      draft.sending = true;
      let sent;
      try {
        sent = await withLineLoadingIndicator(event, () => ownerAlert.pushOwnerAlert(event, summary));
      } catch {
        console.error("[XJW_APPROVED_MERCHANT_ALERT] notification failed (details withheld)");
      } finally {
        draft.sending = false;
      }
      if (sent && state.merchantQuickOrder === draft) delete state.merchantQuickOrder;
      return reply(event.replyToken, sent
        ? textMsg("採購清單已送出。仙加味將確認合作價格、庫存與配送；尚未成立正式訂單。", mainQuick())
        : choiceCard("採購詢價待確認", "清單已保留。通知尚未確認送達，可請人工客服查詢。", [
          { label: "人工客服", text: "我要人工客服" }, { label: "查看採購清單", text: "商採清單" },
        ]));
    }
  }
  // 全域導覽指令不得被進行中的商家表單誤記為聯絡資料、商品或合作需求。
  // 保留表單進度；使用者可稍後輸入「繼續合作洽談」或「繼續商家採購」。
  const businessNavigation = /^(?:(?:FAQ｜|問答｜|使用方式｜).+|看產品|查看產品|看商品|產品|產品總覽|購物車|查看購物車|購買清單|查看購買清單|幫我推薦|搭配組合|怎麼使用|使用方式|食用方式|產品怎麼用|申請試喝|我要試喝|試喝|試喝組|龜鹿飲試喝|常見問題|FAQ|問題整理|直接下單|直接購買|我要下單|立即下單|開始下單|我要買|我要人工客服|人工客服|客服|主選單|返回主選單)$/;
  if ((state.businessInquiry || state.merchantOrderInquiry) &&
      /^(?:開始結帳|結帳|試喝配送｜.+)$/.test(text)) {
    const merchant = Boolean(state.merchantOrderInquiry);
    return reply(event.replyToken, choiceCard("目前有商家資料正在填寫", "請先完成或取消這次商家填寫，再切換試喝或一般選購。原填寫資料與購買清單都沒變動。", [
      { label: "繼續商家填寫", text: merchant ? "繼續商家採購" : "繼續合作洽談" },
      { label: "取消這次填寫", text: merchant ? "取消商家採購" : "取消合作洽談" },
    ]));
  }
  if ((state.businessInquiry || state.merchantOrderInquiry) && /^(?:主選單|返回主選單)$/.test(text)) {
    const merchant = Boolean(state.merchantOrderInquiry);
    return reply(event.replyToken, choiceCard("商家填寫已保留", "這次填寫還沒送出。可返回查看商品，或繼續原本的填寫。", [
      { label: "繼續填寫", text: merchant ? "繼續商家採購" : "繼續合作洽談" },
      { label: "看產品", text: "看產品" },
      { label: "取消這次填寫", text: merchant ? "取消商家採購" : "取消合作洽談" },
    ]));
  }
  if (text === "繼續合作洽談" && state.businessInquiry) {
    const inquiry = state.businessInquiry;
    if (inquiry.step === "category") return reply(event.replyToken, cooperationCategoryCard());
    if (inquiry.step === "details") return reply(event.replyToken, cooperationDetailsCard());
    if (inquiry.step === "confirm") return reply(event.replyToken, cooperationConfirmCard(inquiry, process.env.XJW_B2B_PERSIST_ENABLED === "true"));
    return reply(event.replyToken, choiceCard("填寫商家資訊", "請輸入商家／公司名稱、聯絡人與聯絡方式。", [cooperationCancel]));
  }
  if (text === "繼續商家採購" && state.merchantOrderInquiry) {
    const merchant = state.merchantOrderInquiry;
    const prompt = merchant.step === "contact" ? "請提供商家名稱、聯絡人及聯絡方式。" : merchant.step === "items" ? "請提供商品名稱、規格與數量。" : merchant.step === "delivery" ? "請提供交貨地區、交期與需求。" : "請確認送出詢價、重新填寫或取消。";
    const isConfirm = merchant.step === "confirm";
    const durable = process.env.XJW_B2B_PERSIST_ENABLED === "true";
    const id = merchant.receiptPayload?.id;
    const buttons = [
      ...(isConfirm && (!durable || id) ? [{ label: "確認送出詢價", text: durable ? "確認送出商家詢價｜" + id : "確認送出商家詢價" }] : []),
      ...(isConfirm ? [{ label: "重新填寫", text: "商家下單" }] : []),
      { label: "取消", text: "取消商家採購" },
    ];
    const body = isConfirm
      ? (durable && !id ? "商家詢價草稿未能確認，請重新填寫。" :
         ["商家與聯絡方式：" + merchant.data.contact, "商品與預估數量：" + merchant.data.items, "交貨及其他需求：" + merchant.data.delivery, "送出僅代表詢價，尚未成立訂單。"].join("\n"))
      : prompt;
    return reply(event.replyToken, choiceCard(isConfirm ? "確認商家採購詢價" : "繼續商家採購", body, buttons, !isConfirm));
  }
  // Confirmed merchant purchase quotations share the signed, actor-bound B2B D1 intake.
  // No order is created and no CRM/order status is modified.
  const durableInquiryEnabled = process.env.XJW_B2B_PERSIST_ENABLED === "true";
  const inquiryOptions = { secret: process.env.XJW_B2B_INTAKE_SECRET };
  const merchantReceiptCommand = text.match(/^確認送出商家詢價｜(B2B-[a-f0-9-]{36})$/i);
  if (durableInquiryEnabled && merchantReceiptCommand) {
    const {accessDraft,persistAndNotify}=require("./business-inquiry-intake");
    const id=merchantReceiptCommand[1];
    const draft=await accessDraft("load-draft", event.source.userId, inquiryOptions, {id});
    if (!draft) return reply(event.replyToken,textMsg("商家詢價收件狀態暫時無法確認，請保留訊息並稍後重試。"));
    const payload=draft.payload;
    if (payload?.id!==id || payload.category !== "批發採購")
      return reply(event.replyToken,textMsg("這份商家採購詢價草稿已失效，請重新輸入「商家下單」。"));
    const summary=`【商家採購詢價】\n合作編號：${id}\n商家與聯絡方式：${payload.businessContact}\n${payload.details}`;
    const receipt=await withLineLoadingIndicator(event,()=>persistAndNotify(
      {receiptPayload:payload},null,()=>ownerAlert.pushOwnerAlert(event,summary),{...inquiryOptions,actorUserId:event.source.userId},
    ));
    if (receipt && state.merchantOrderInquiry?.receiptPayload?.id===id) delete state.merchantOrderInquiry;
    return reply(event.replyToken,textMsg(
      receipt ? `商家採購詢價已收件，編號：${id}。專人將確認報價、庫存及配送；確認前尚未成立訂單。`
        : "尚未確認商家詢價收件，請保留對話並稍後重新送出。",
      receipt ? mainQuick() : [{label:"重新確認送出",text}],
    ));
  }

  // 商家採購詢價獨立於一般消費者結帳：未核准報價不成立訂單，也不寫入 CRM。
  if (/^(商家下單|商家採購|批發下單|商家訂貨|批發訂貨)$/.test(text)) {
    if (durableInquiryEnabled && !await require("./business-inquiry-intake").accessDraft("discard-draft", event.source.userId, inquiryOptions))
      return reply(event.replyToken,textMsg("目前無法重設商家詢價草稿，請稍後重試。"));
    delete state.businessInquiry;
    state.merchantOrderInquiry = { step: "contact", data: {} };
    return reply(event.replyToken, textMsg("仙加味｜商家採購詢價\n請提供商家名稱、聯絡人及聯絡方式（可填「以 LINE 聯絡」）。\n報價、供貨及付款配送方式均由專人確認後提供；本流程不會直接成立訂單。", [{label:"取消",text:"取消商家採購"}]));
  }
  if (text === "取消商家採購") {
    if (durableInquiryEnabled && !await require("./business-inquiry-intake").accessDraft("discard-draft", event.source.userId, inquiryOptions))
      return reply(event.replyToken,textMsg("目前無法確認商家詢價取消狀態，請稍後重試。"));
    delete state.merchantOrderInquiry;
    return reply(event.replyToken, textMsg("已取消本次商家採購詢價。需要時可再輸入「商家下單」。", mainQuick()));
  }
  if (state.merchantOrderInquiry && !businessNavigation.test(text)) {
    const merchant = state.merchantOrderInquiry;
    if (merchant.step === "contact") {
      if (text.length < 4) return reply(event.replyToken, textMsg("請提供商家名稱、聯絡人及聯絡方式；也可填「以 LINE 聯絡」。"));
      if (durableInquiryEnabled && text.trim().length>240) return reply(event.replyToken,textMsg("商家名稱與聯絡方式請精簡至240字內，避免未經告知截斷資料。"));
      merchant.data.contact = text.slice(0, 240);
      merchant.step = "items";
      return reply(event.replyToken, textMsg("請輸入想採購的商品名稱、規格及數量（可一次列多項）。\n例如：龜鹿飲30cc玻璃罐 20罐；龜鹿膏 5罐。\n數量與價格均需由專人確認。", [{label:"取消",text:"取消商家採購"}]));
    }
    if (merchant.step === "items") {
      if (text.length < 4) return reply(event.replyToken, textMsg("請提供至少一項商品及預估數量。"));
      if (durableInquiryEnabled && text.trim().length>240) return reply(event.replyToken,textMsg("商家採購商品與數量請精簡至240字內，完整保留輸入內容後才可安全記錄。"));
      merchant.data.items = text.slice(0, durableInquiryEnabled ? 240 : 600);
      merchant.step = "delivery";
      return reply(event.replyToken, textMsg("請提供預計交貨地區、希望交期及其他需求；若尚未確定可回覆「待討論」。", [{label:"取消",text:"取消商家採購"}]));
    }
    if (merchant.step === "delivery") {
      if (durableInquiryEnabled && text.trim().length>110) return reply(event.replyToken,textMsg("交貨地區、交期及其他需求請精簡至110字內，避免寫入時遺漏重要資料。"));
      merchant.data.delivery = text.slice(0, durableInquiryEnabled ? 110 : 300);
      let confirmCommand = "確認送出商家詢價";
      if (durableInquiryEnabled) {
        const {merchantToBusinessInquiry}=require("./merchant-order-inquiry");
        const {prepareInquiry,accessDraft}=require("./business-inquiry-intake");
        const record=merchantToBusinessInquiry(merchant.data);
        if (!record) return reply(event.replyToken,textMsg("商家詢價內容需要完整的商家資訊、商品數量及交貨需求，請輸入「商家下單」重新填寫。"));
        const origin=require("./line-source-attribution").getRemembered(event.source.userId)?.sourceDetail;
        const payload=prepareInquiry(record,origin);
        const saved=await accessDraft("save-draft", event.source.userId, inquiryOptions, {payload});
        if (saved?.id!==payload.id) return reply(event.replyToken,textMsg("商家詢價草稿尚未安全保存，請保留內容並再次送出交貨需求，或洽人工客服。"));
        merchant.receiptPayload=payload;
        confirmCommand+="｜"+payload.id;
      }
      merchant.step = "confirm";
      return reply(event.replyToken, choiceCard("確認商家採購詢價", `\n商家與聯絡方式：${merchant.data.contact}\n商品與預估數量：${merchant.data.items}\n交貨及其他需求：${merchant.data.delivery}\n\n送出僅代表詢價，不代表價格核定、訂單成立或保證供貨。`, [{label:"確認送出詢價",text:confirmCommand},{label:"重新填寫",text:"商家下單"},{label:"取消",text:"取消商家採購"}], false));
    }
    if (merchant.step === "confirm") {
      if (durableInquiryEnabled) return reply(event.replyToken,textMsg(
        merchant.receiptPayload?.id ? "請點選原確認按鈕，或輸入「商家下單」重新填寫。" : "請重新輸入「商家下單」以安全保存並確認詢價。",
        merchant.receiptPayload?.id ? [{label:"確認送出詢價",text:"確認送出商家詢價｜"+merchant.receiptPayload.id},{label:"重新填寫",text:"商家下單"},{label:"取消",text:"取消商家採購"}] : mainQuick(),
      ));
      if (text !== "確認送出商家詢價") return reply(event.replyToken, textMsg("請選擇「確認送出詢價」、「重新填寫」或「取消」。", [{label:"確認送出詢價",text:"確認送出商家詢價"},{label:"重新填寫",text:"商家下單"},{label:"取消",text:"取消商家採購"}]));
      const summary = `【商家採購詢價】\n商家與聯絡方式：${merchant.data.contact}\n商品與預估數量：${merchant.data.items}\n交貨與其他需求：${merchant.data.delivery}`;
      const sent = await withLineLoadingIndicator(event, () =>
        ownerAlert.pushOwnerAlert(event, summary).catch(error => { console.error("[XJW_MERCHANT_INQUIRY_ALERT] notification failed (details withheld)");return false; }));
      if (sent) delete state.merchantOrderInquiry;
      return reply(event.replyToken, textMsg(sent ? "商家採購詢價已通知仙加味負責人。專人將確認報價、庫存及配送，確認前尚未成立訂單。" : "商家詢價內容已整理，但管理員通知尚未成功。請保留對話並洽人工客服，或稍後再次按「確認送出詢價」。", sent ? mainQuick() : [{label:"再次送出",text:"確認送出商家詢價"},{label:"人工客服",text:"我要人工客服"}]));
    }
  }

  const inquiryCommand = text.match(/^確認送出合作洽談｜(B2B-[a-f0-9-]{36})$/i);
  if (durableInquiryEnabled && inquiryCommand) {
    const { accessDraft, persistAndNotify } = require("./business-inquiry-intake");
    const id = inquiryCommand[1];
    const draft = await accessDraft("load-draft", event.source.userId, inquiryOptions, { id });
    if (!draft) return reply(event.replyToken, textMsg("目前無法確認合作草稿，請稍後重試。"));
    if (draft.payload?.id !== id) return reply(event.replyToken, textMsg("這份合作草稿已失效，請重新輸入「商家合作」。"));
    const payload = draft.payload;
    const summary = `【商家合作洽談】\n合作編號：${id}\n合作類型：${payload.category}\n商家與聯絡方式：${payload.businessContact}\n需求：${payload.details}`;
    const receipt = await withLineLoadingIndicator(event, () => persistAndNotify(
      { receiptPayload: payload }, null, () => ownerAlert.pushOwnerAlert(event, summary), { ...inquiryOptions, actorUserId: event.source.userId },
    ));
    if (receipt && state.businessInquiry?.receiptPayload?.id === id) delete state.businessInquiry;
    return reply(event.replyToken, textMsg(
      receipt ? `已收到合作洽談，編號：${id}。仙加味將由專人接續聯繫。` : "尚未確認收件，請稍後重新送出。",
      receipt ? mainQuick() : [{ label: "重新送出", text }],
    ));
  }

  // 商家合作洽談：分類 → 商家資訊 → 需求 → 確認送出，避免空白訊息造成誤通知。
  if (/^(商家合作|合作洽談|批發合作|通路合作|異業合作|我要合作|合作諮詢)$/.test(text)) {
    if (durableInquiryEnabled && !await require("./business-inquiry-intake").accessDraft("discard-draft", event.source.userId, inquiryOptions)) {
      return reply(event.replyToken, textMsg("目前無法重設合作草稿，請稍後再試。"));
    }
    delete state.merchantOrderInquiry;
    state.businessInquiry = { step: "category", data: {} };
    return reply(event.replyToken, cooperationCategoryCard());
  }
  if (text === "取消合作洽談") {
    if (durableInquiryEnabled && !await require("./business-inquiry-intake").accessDraft("discard-draft", event.source.userId, inquiryOptions)) {
      return reply(event.replyToken, textMsg("目前無法取消合作草稿，請稍後再試。"));
    }
    delete state.businessInquiry;
    return reply(event.replyToken, textMsg("已結束合作洽談填寫。如需再次洽談，請輸入「商家合作」。", mainQuick()));
  }
  if (state.businessInquiry && !businessNavigation.test(text)) {
    const inquiry = state.businessInquiry;
    const selected = text.match(/^合作類型｜(批發採購|經銷|通路寄賣|產品開發|鹿角原料|品牌異業|其他合作)$/);
    if (selected && inquiry.step === "category") {
      inquiry.data.category = selected[1];
      inquiry.step = "business";
      return reply(event.replyToken, textMsg("請回覆「商家／公司名稱、聯絡人姓名、聯絡電話」；可一起提供所在地區。\n例如：○○商行／王先生／09xxxxxxxx／台北市。\n不方便提供電話，也可以寫「以 LINE 聯絡」。", [{label:"取消",text:"取消合作洽談"}]));
    }
    if (inquiry.step === "category") return reply(event.replyToken, cooperationCategoryCard());
    if (inquiry.step === "business" && !text.startsWith("合作類型｜")) {
      if (text.length < 4) return reply(event.replyToken, textMsg("請提供商家名稱與聯絡方式，或輸入「取消合作洽談」。"));
      inquiry.data.business = text.slice(0, 240);
      inquiry.step = "details";
      return reply(event.replyToken, cooperationDetailsCard());
    }
    if (inquiry.step === "details") {
      const detailOption = text.match(/^合作需求｜(了解商品|索取報價|批量採購|寄賣通路|品牌合作|其他)$/);
      if (detailOption && detailOption[1] === "其他") return reply(event.replyToken, textMsg("請直接輸入希望合作的內容，例如商品、數量或合作方式。", [{label:"取消",text:"取消合作洽談"}]));
      if (!detailOption && text.length < 3) return reply(event.replyToken, cooperationDetailsCard());

      inquiry.data.details = (detailOption ? detailOption[1] : text).slice(0, 400);
      if (durableInquiryEnabled) {
        const { prepareInquiry, accessDraft } = require("./business-inquiry-intake");
        const origin = require("./line-source-attribution").getRemembered(event.source.userId)?.sourceDetail;
        const payload = prepareInquiry(inquiry, origin);
        const saved = await accessDraft("save-draft", event.source.userId, inquiryOptions, { payload });
        if (saved?.id !== payload.id) return reply(event.replyToken, textMsg("合作草稿尚未保存，請再送出原合作需求，或洽人工客服。"));
      }
      inquiry.step = "confirm";
      return reply(event.replyToken, cooperationConfirmCard(inquiry, durableInquiryEnabled));
    }
    if (!durableInquiryEnabled && inquiry.step === "confirm" && text === "確認送出合作洽談") {
      // A failed or unconfirmed owner push must not discard the inquiry.
      // Concurrent double taps must not send the same merchant request twice.
      if (inquiry.sending) return reply(event.replyToken, textMsg("合作需求正在確認送達，請勿重複送出。"));
      inquiry.sending = true;
      const summary = `【商家合作洽談】\n合作類型：${inquiry.data.category}\n商家與聯絡方式：${inquiry.data.business}\n需求：${inquiry.data.details}`;
      let sent;
      try {
        sent = await withLineLoadingIndicator(event, () =>
          ownerAlert.pushOwnerAlert(event, summary).catch(() => {
            console.error("[XJW_PARTNER_ALERT] notification failed (details withheld)");
            return false;
          }));
      } finally {
        inquiry.sending = false;
      }
      if (sent) delete state.businessInquiry;
      return reply(event.replyToken, textMsg(
        sent ? "合作洽談資料已送出，仙加味將由專人接續聯繫。感謝您的洽詢。"
          : "合作資料尚未確認送達，內容已保留。請點選「重新送出」，或洽人工客服。",
        sent ? mainQuick() : [
          {label:"重新送出",text:"確認送出合作洽談"},
          {label:"人工客服",text:"我要人工客服"},
          {label:"取消",text:"取消合作洽談"}
        ]
      ));
    }
  }

  // 合作表單確認階段不接受任意文字覆寫，亦不可誤觸發送出。
  if (state.businessInquiry?.step === "confirm" && !businessNavigation.test(text)) {
    return reply(event.replyToken, cooperationConfirmCard(state.businessInquiry, durableInquiryEnabled));
  }

  // 商品目錄更新不可阻擋 LINE 即時回覆；先使用上次核准的快照，背景同步新品。
  if (/^(?:看產品|查看產品|看商品|產品|直接下單|直接購買|我要下單|立即下單|開始下單|我要買|商品下一頁｜|詢問商品｜)/.test(text)) {
    schedulePublicCatalogRefresh();
  }

  const nextProductsMatch = text.match(/^商品下一頁｜(\d+)$/);
  if (nextProductsMatch) return reply(event.replyToken, productCarousel(Number(nextProductsMatch[1])));

  // 丹參茶包商品總覽、六款口味、單一口味確認與詢問訂購，均維持每盒480元。
  if (/^(丹參茶|丹參茶包|丹參茶包系列)$/.test(text) || text === "詢問商品｜danshen-tea-collection") {
    return reply(event.replyToken, danshenMenu.menu());
  }
  const flavorMatch = text.match(/^選擇丹參口味｜([a-z0-9-]+)$/);
  if (flavorMatch) {
    const selected = danshenMenu.chosen(flavorMatch[1], absoluteUrl);
    return reply(event.replyToken, selected || danshenMenu.menu());
  }
  const teaQuantityMatch = text.match(/^丹參數量｜([a-z0-9-]+)$/);
  if (teaQuantityMatch) {
    return reply(event.replyToken, danshenMenu.quantityMenu(teaQuantityMatch[1]) || danshenMenu.menu());
  }
  const teaInquiryMatch = text.match(/^丹參訂購｜([a-z0-9-]+)(?:｜([1-9][0-9]?|其他))?$/);
  if (teaInquiryMatch) {
    const summary = danshenMenu.inquiry(teaInquiryMatch[1], teaInquiryMatch[2]);
    return reply(event.replyToken, summary
      ? textMsg(summary, [
          {label:"重新選盒數",text:"丹參數量｜"+teaInquiryMatch[1]},
          {label:"重新選口味",text:"丹參茶包系列"},
          {label:"查看商品",uri:absoluteUrl("product-danshen-tea.html#"+teaInquiryMatch[1])},
        ])
      : danshenMenu.menu());
  }

  const partnerQtyMatch = text.match(/^選擇其他商品數量｜([^｜]+)$/);
  if (partnerQtyMatch) {
    const product = publicCatalog.current().find(item => item.id === partnerQtyMatch[1]);
    if (!product) return reply(event.replyToken, textMsg("找不到這項商品，請重新查看產品。", mainQuick()));
    const retail = partnerRetail(product);
    const unit = retail?.unit || "盒";
    const price = Number(retail?.promotionPrice || retail?.price || 0);
    const buttons = (retail?.inquiryOnly ? [1, 6, 12] : [1, 2, 3]).map(qty => ({
      label: `${qty}${unit}`,
      text: `${retail?.inquiryOnly ? "詢問其他商品數量" : "加入其他商品購物車"}｜${product.id}｜${qty}`
    }));
    buttons.push({ label: "人工客服", text: "我要人工客服" });
    return reply(event.replyToken, flexCard(`${product.name}｜選擇數量`,
      `${product.specification}\n${retail ? retail.label : "售價請洽客服確認"}\n點選數量即可繼續。`, buttons));
  }

  const partnerCartMatch = text.match(/^加入其他商品購物車｜([^｜]+)｜(\d+)$/);
  if (partnerCartMatch) {
    const hold = trialCheckoutHold(state);
    if (hold) return reply(event.replyToken, trialCheckoutHoldReply(hold));
    const product = publicCatalog.current().find(item => item.id === partnerCartMatch[1]);
    const qty = Number(partnerCartMatch[2]);
    const retail = product && partnerRetail(product);
    const price = Number(retail?.promotionPrice || retail?.price || 0);
    if (!product || !Number.isInteger(qty) || qty < 1 || qty > 99 || !retail || retail.inquiryOnly === true || price <= 0)
      return reply(event.replyToken, textMsg("目前無法加入這項商品，請洽人工客服。", [{ label: "人工客服", text: "我要人工客服" }]));
    const id = product.id;
    const item = state.cart.find(entry => entry.id === id);
    if (item) {
      item.qty += qty;
      item.total = item.qty * price;
    } else {
      state.cart.push({ id, name: product.name, qty, unit: retail.unit || "盒", total: qty * price, label: "核准售價", partner: true });
    }
    return reply(event.replyToken, cartFlex(state));
  }

  const partnerQtyInquiryMatch = text.match(/^詢問其他商品數量｜([^｜]+)｜(\d+)$/);
  if (partnerQtyInquiryMatch) {
    const product = publicCatalog.current().find(item => item.id === partnerQtyInquiryMatch[1]);
    if (!product) return reply(event.replyToken, textMsg("找不到這項商品，請重新查看產品。", mainQuick()));
    const qty = Number(partnerQtyInquiryMatch[2]);
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) return reply(event.replyToken, textMsg("數量不正確，請重新選擇。", mainQuick()));
    const retail = partnerRetail(product);
    const unit = retail?.unit || "盒";
    const price = Number(retail?.promotionPrice || retail?.price || 0);
    return reply(event.replyToken, textMsg(
      `商品：${product.name}\n數量：${qty}${unit}\n金額、優惠與運費由專人確認\n請將以上需求傳送給人工客服確認供貨、配送及付款。`,
      [{ label: "人工客服", text: "我要人工客服" }, { label: "重新選數量", text: `選擇其他商品數量｜${product.id}` }, { label: "看產品", text: "看產品" }]
    ));
  }

  const partnerInquiryMatch = text.match(/^詢問商品｜([^｜]+)$/);
  if (partnerInquiryMatch) {
    const product = publicCatalog.current().find(item => item.id === partnerInquiryMatch[1]);
    if (!product) return reply(event.replyToken, textMsg("找不到這項商品，請重新查看產品。", mainQuick()));
    const retail = partnerRetail(product);
    return reply(event.replyToken, textMsg(
      `商品：${product.name}\n規格：${product.specification}\n${retail ? retail.label : "售價請洽客服確認"}\n如需訂購，請點選人工客服確認供貨與配送。`,
      [{ label: "人工客服", text: "我要人工客服" }, { label: "商品詳細介紹", uri: absoluteUrl(product.page) }, { label: "全部商品", text: "看產品" }]
    ));
  }

  const productDetailMatch = text.match(/^產品詳情｜([^｜]+)$/);
  if (productDetailMatch) {
    const product = getProduct(productDetailMatch[1]);
    if (!state.checkout && !state.businessInquiry && !state.merchantOrderInquiry && !state.merchantQuickOrder && !state.consumerCustomQuantityId) rememberProductContext(state, product);
    return reply(event.replyToken, product ? { type: "flex", altText: product.displayName, contents: productBubble(product) } : productMenuReply());
  }

  const comboDetailMatch = text.match(/^(?:搭配方案|搭配組數)｜(\d+)$/);
  if (comboDetailMatch) return reply(event.replyToken, comboQtyMenu(comboDetailMatch[1]));

  const trialShippingMatch = text.match(/^試喝配送｜(.+)$/);
  if (trialShippingMatch) return reply(event.replyToken, startTrialCheckout(state, trialShippingMatch[1]));

  if (/^(申請試喝|我要試喝|試喝|試喝組|龜鹿飲試喝)$/.test(text)) {
    return reply(event.replyToken, trialCampaignReply());
  }

  // 優先分流個人健康／藥物問題；不覆蓋一般商品詢價、試喝及配送。
  // 急迫症狀與食品安全已於進入表單之前分流。
  // 顧客明確要求中醫師資訊時才開啟外部轉介；一般個人健康疑問先留在仙加味人工客服。
  if (isExplicitDoctorReferralRequest(text)) {
    return reply(event.replyToken, doctorReferralReply());
  }
  if (isSensitiveHealthQuestion(text)) {
    // 僅送內部「待人工查看」提醒，不推送顧客病史、用藥或健康問題內文。
    // 限制同一顧客 30 分鐘內重複通知；未設定 OWNER_LINE_USER_ID 時不影響顧客回覆。
    const now = Date.now();
    if (now - Number(state.lastHealthIntakeAlertAt || 0) >= 30 * 60 * 1000) {
      state.lastHealthIntakeAlertAt = now;
      void ownerAlert.pushOwnerAlert(event, "個人適用性詢問，請至仙加味 LINE OA 收件匣查看")
        .catch(error => console.error("[XJW_OWNER_ALERT] sensitive-intake failed (details withheld)"));
    }
    return reply(event.replyToken, healthQuestionIntakeReply());
  }

  // Search runs only after the medical safety and active-form safeguards.
  if (searchRequest?.directProductId) {
    const selected=getProduct(searchRequest.directProductId);
    if(selected) {
      rememberProductContext(state,selected);
      return reply(event.replyToken,{type:"flex",altText:selected.displayName,contents:productBubble(selected)});
    }
  }
  if (searchRequest) return reply(event.replyToken,customerSearchReply(searchRequest));

  if (text === "移除舊組合" && hasUnavailableCombo(state.cart)) {
    if (state.checkout?.sending) return reply(event.replyToken, textMsg("需求正在送出，請稍候。"));
    state.cart = state.cart.filter(item => !hasUnavailableCombo([item]));
    if (!state.checkout?.trial) state.checkout = null;
    return reply(event.replyToken, cartFlex(state));
  }
  const navigation = state.checkout ? checkoutNavigationReply(state, text) : null;
  if (navigation) return reply(event.replyToken, navigation);
  if (state.checkout) return continueCheckout(event, state, text);

  if (danshenMenu.variants().some(p => p.name === text)) {
    const chosen = danshenMenu.variants().find(p => p.name === text);
    return reply(event.replyToken, danshenMenu.chosen(chosen.id, absoluteUrl));
  }

  // 優惠價不在自動回覆中揭露，交由客服核對活動資格及購買數量。
  if (/^(有優惠嗎|有沒有優惠|優惠|活動優惠|優惠活動|折扣|優惠價|有特價嗎)$/.test(text)) {
    return reply(event.replyToken, flexCard('優惠與活動諮詢',
      '商品金額與優惠依商品、購買數量及當期條件由專人確認，請告訴我們商品名稱及預計購買數量，由客服協助確認。',
      [{ label: '詢問人工客服', text: '我要人工客服' }, { label: '查看商品', text: '看產品' }]
    ));
  }

  // Approved published partner catalog item without a generic food-category matcher.
  // The exact opt-in CTA is normalized first; do not invent prices or offer checkout.
  if (text === "參仲四物飲") {
    return reply(event.replyToken, flexCard("參仲四物飲",
      "這款為其他廠牌公開商品。正式包裝、成分與規格請依仙加味官網商品頁及原廠標示核對；現貨、售價與配送由人工客服確認。",
      [{label:"查看正式商品介紹",uri:absoluteUrl("product-jinan-siwuyin.html")},
       {label:"仙加味商品與購買諮詢",text:"我要人工客服"}]));
  }
  const partnerInquiry = require('./partner-inquiry.js').findPartnerInquiry(text);
  if (partnerInquiry) {
    const license = partnerInquiry.medicine?.classification === 'licensed-traditional-medicine'
      ? partnerInquiry.medicine : null;
    if (license) {
      // 成藥許可證 ≠ 乙類成藥網售資格；有相應藥商營業項目時仍可提供實體店面服務。
      // 不宣傳療效、不顯示網路結帳，不把一般詢價直接轉給中醫師。
      return reply(event.replyToken, flexCard(license.licensedName || partnerInquiry.name,
        '本品經衛福部登記為中藥成藥（許可證：' + license.licenseNo + '）。可先由人工客服確認藥商營業範圍內的門市供貨及合法取得方式；此處不提供本品網路結帳。如涉及個人體質、疾病、正在服藥或是否適合使用，才另外由專業中醫師評估。',
        [{ label: '詢問人工客服', text: '我要人工客服' }]
      ));
    }
    if (partnerInquiry.food?.classification === 'merchant-confirmed-food') {
      const food = partnerInquiry.food;
      const name = partnerInquiry.name === '龜鹿活力飲'
        ? '龜鹿活力飲（葡萄糖胺）' : partnerInquiry.name;
      const ingredients = Array.isArray(food.ingredients) && food.ingredients.length
        ? '\n原廠包裝所列原料：' + food.ingredients.join('、') + '。' : '';
      const partnerSoupBlock = PARTNER_SOUP_BLOCK_IDS.has(partnerInquiry.id);
      return reply(event.replyToken, flexCard(name,
        (partnerSoupBlock ? PARTNER_SOUP_BLOCK_SOURCE : '這款為其他廠牌食品，可先查看原廠商品資訊。') +
        (food.size ? '\n包裝規格：' + food.size + '。' : '') +
        ingredients +
        (partnerRetail(partnerInquiry)?.label ? '\n' + partnerRetail(partnerInquiry).label : '') +
        '\n售價、現貨批次、購買及配送請由人工客服確認。此處不提供療效或個人醫療判斷。',
        [
          ...(partnerInquiry.publicPage && food.websitePublic
            ? [{ label: '查看商品介紹', uri: absoluteUrl(partnerInquiry.publicPage) }] : []),
          { label: '認識成分', uri: absoluteUrl(partnerSoupBlock ? 'ingredients.html#ingredient-role-guide' : 'ingredients.html') },
          { label: '仙加味商品及購買諮詢', text: '我要人工客服' }
        ]
      ));
    }
    return reply(event.replyToken, flexCard(partnerInquiry.name,
      partnerInquiry.publicPage
        ? '可先查看正式商品介紹；價格與供貨由人工客服確認。'
        : '已收到您的商品詢問，請由人工客服確認商品標示、門市服務及適用的服務方式。', [
        ...(partnerInquiry.publicPage ? [{ label: '查看商品介紹', uri: absoluteUrl(partnerInquiry.publicPage) }] : []),
        { label: '人工商品諮詢', text: '我要人工客服' }
      ]));
  }

  if (/^(商品分類|其他廠牌|其他品牌|全部商品|商品總覽)$/.test(text)) {
    return reply(event.replyToken, flexCard('仙加味｜商品分類', '仙加味自有品牌與其他廠牌商品分開標示。先到官網查看正式圖片、規格與介紹；價格、供貨及適用的服務方式由 LINE 人工確認，部分商品僅提供門市諮詢。', [
      { label: '全部商品', uri: absoluteUrl('products.html') },
      { label: '其他廠牌商品', uri: absoluteUrl('products.html#partner-brand-catalog') },
      { label: '人工客服', text: '我要人工客服' }
    ]));
  }

  const quoteQtyMatch = text.match(/^詢價數量｜([^｜]+)｜(\d+)$/);
  if (quoteQtyMatch) {
    const product = getProduct(quoteQtyMatch[1]);
    const qty = Number(quoteQtyMatch[2]);
    if (!product || !Number.isInteger(qty) || qty < 1 || qty > 99) return reply(event.replyToken, textMsg("請重新選擇商品及數量。", mainQuick()));
    const message = "已選擇：" + product.displayName + "｜" + productSpecText(product) + "\n數量：" + qty + (product.unit || "件") + "\n請點選人工客服確認最新售價、優惠及訂購方式。";
    return reply(event.replyToken, choiceCard("確認商品詢價", message, [{ label: "人工客服", text: "我要人工客服" }, { label: "重新選擇", text: "選擇數量｜" + product.id }, { label: "看產品", text: "看產品" }]));
  }

  // 一般客人固定數量之外，可自行輸入純數字；未核准報價的商品維持詢價。
  const customQtyStart = text.match(/^自訂數量｜([^｜]+)$/);
  if (customQtyStart) {
    const p = getProduct(customQtyStart[1]);
    if (!p) return reply(event.replyToken,textMsg("找不到這項商品，請重新選擇。",mainQuick()));
    state.consumerCustomQuantityId = p.id;
    return reply(event.replyToken,choiceCard("輸入商品數量", "請直接輸入數字（1～99），例如：12。單位："+orderUnit(p)+"；商品規格："+(p.spec||p.size||"依商品頁標示")+"。",[{label:"返回數量選單",text:"選擇數量｜"+p.id},{label:"取消",text:"取消自訂數量"}]));
  }
  if (text === "取消自訂數量") {
    delete state.consumerCustomQuantityId;
    return reply(event.replyToken,textMsg("已取消自訂數量。",mainQuick()));
  }
  if (state.consumerCustomQuantityId && /^[1-9][0-9]{0,1}$/.test(text)) {
    const p=getProduct(state.consumerCustomQuantityId);
    delete state.consumerCustomQuantityId;
    if (!p) return reply(event.replyToken,textMsg("商品已更新，請重新選擇。",mainQuick()));
    const qty=Number(text);
    const price=Number(p.price);
    const action=p.quoteOnly===true||!Number.isFinite(price)||price<=0?"詢價數量":"加入購物車";
    // 經由原有驗證與金額計算邏輯處理，避免另造結帳路徑。
    text=action+"｜"+p.id+"｜"+qty;
  }
  if (state.consumerCustomQuantityId && text === "選擇數量｜" + state.consumerCustomQuantityId) {
    delete state.consumerCustomQuantityId;
  }
  if (state.consumerCustomQuantityId && !/^(看產品|購物車|查看購買清單|商家合作|我要人工客服)$/.test(text)) {
    return reply(event.replyToken,choiceCard("輸入商品數量", "請輸入 1～99 的數字，或點選返回數量選單。",[{label:"返回數量選單",text:"選擇數量｜"+state.consumerCustomQuantityId},{label:"取消",text:"取消自訂數量"}]));
  }

  const qtyMatch = text.match(/^選擇數量｜([^｜]+)$/);
  if (qtyMatch) {
    const product = getProduct(qtyMatch[1]);
    return reply(event.replyToken, product ? qtyMenu(product) : textMsg("找不到這項產品，請重新選擇。", mainQuick()));
  }

  const addComboMatch = text.match(/^加入組合｜(\d+)｜(\d+)$/);
  if (addComboMatch) {
    const combo = getCombo(addComboMatch[1]);
    const qty = Number(addComboMatch[2]);
    if (!combo || qty <= 0) return reply(event.replyToken, textMsg("加入搭配組合失敗，請重新選擇。", mainQuick()));
    addComboCart(state, combo, addComboMatch[1], qty);
    return reply(event.replyToken, cartFlex(state));
  }

  const addMatch = text.match(/^加入購物車｜([^｜]+)｜(\d+)$/);
  if (addMatch) {
    const product = getProduct(addMatch[1]);
    const qty = Number(addMatch[2]);
    if (!product || qty <= 0) return reply(event.replyToken, textMsg("加入購物車失敗，請重新選擇。", mainQuick()));
    if (product.quoteOnly) return reply(event.replyToken, qtyMenu(product));
    addCart(state, product, qty);
    return reply(event.replyToken, cartFlex(state));
  }

  const usageMatch = text.match(/^使用方式｜([^｜]+)$/);
  if (usageMatch) {
    const product = getProduct(usageMatch[1]);
    if (!state.checkout && !state.businessInquiry && !state.merchantOrderInquiry && !state.merchantQuickOrder && !state.consumerCustomQuantityId) rememberProductContext(state, product);
    return reply(event.replyToken, product ? usageReply(product) : usageChooserReply());
  }

  if (/清空購物車|清空清單/.test(text)) {
    state.cart = [];
    return reply(event.replyToken, cartFlex(state));
  }

  if (/^(看產品|查看產品|看商品|產品|直接下單|直接購買|我要下單|立即下單|開始下單|我要買)$/.test(text)) {
    return reply(event.replyToken, productMenuReply());
  }

  // Resolve a short contextual question only after the form and safety routes.
  if (followup && !state.checkout && !state.businessInquiry && !state.merchantOrderInquiry &&
      !state.merchantQuickOrder && !state.consumerCustomQuantityId &&
      state.lastProductId && Date.now()-state.lastProductAt < 30*60*1000) {
    const recent = getProduct(state.lastProductId);
    if (recent) return reply(event.replyToken, productFollowupCard(followup,recent));
  }
  // A missing or expired selection is not an invitation to guess.
  if (followup && !state.checkout && !state.businessInquiry && !state.merchantOrderInquiry &&
      !state.merchantQuickOrder && !state.consumerCustomQuantityId) {
    if(followup==="amount") return reply(event.replyToken,amountChoiceCard(null));
    if(followup==="delivery") return reply(event.replyToken,deliveryChoiceCard(null));
    if(followup==="trial") return reply(event.replyToken,trialCampaignReply());
    if(followup==="buy") return reply(event.replyToken,productMenuReply());
    if(!/^(價格|售價|價錢|多少錢)$/.test(text)) {
      return reply(event.replyToken,choiceCard("您想了解哪款商品？","各款商品的成分、規格、用法及出貨方式不同，點選品項即可查看您剛才詢問的內容。",[
        ...DATA.products.slice(0,8).map(p=>({label:String(p.displayName||p.name).slice(0,20),text:"商品問答｜"+p.id+"｜"+followup})),
        {label:"其他商品",text:"看產品"},{label:"人工客服",text:"我要人工客服"}]));
    }
  }
  if (/^(價格方案|價格|售價|價錢|多少錢|優惠)$/.test(text)) {
    return reply(event.replyToken, priceCarousel());
  }

  if (/購物車|購買清單|查看購買清單/.test(text)) {
    return reply(event.replyToken, cartFlex(state));
  }

  if (/^(開始結帳|結帳)$/.test(text)) {
    return reply(event.replyToken, state.cart.length ? startCheckout(state) : cartFlex(state));
  }

  if (/搭配組合|食補搭配|產品搭配|組合怎麼搭|搭配方式/.test(text)) {
    return reply(event.replyToken, comboMenuReply());
  }

  if (/^(怎麼使用|使用方式|食用方式|產品怎麼用)$/.test(text)) {
    return reply(event.replyToken, usageChooserReply());
  }

  if (/^(幫我推薦|怎麼選|不知道怎麼選)$/.test(text)) {
    return reply(event.replyToken, recommendReply());
  }

  if (text.startsWith("FAQ｜")) return reply(event.replyToken, faqTopicReply(text.slice(4)));
  if (text.startsWith("問答｜")) return reply(event.replyToken, faqAnswerReply(text.slice(3)));

  if (/^(常見問題|FAQ|問題整理)$/.test(text)) {
    return reply(event.replyToken, faqReply());
  }

  if (/配送付款|配送方式|付款方式|怎麼付款|怎麼配送/.test(text)) {
    return reply(event.replyToken, {
      type: "flex",
      altText: "仙加味配送與付款",
      contents: mascotBubble(
        "配送與付款｜小老闆幫你整理",
        `付款方式：${(DATA.payments || ["現金付款", "匯款", "貨到付款"]).join("、")}\n\n配送方式：${(DATA.shipping || ["宅配", "7-11賣貨便", "雙北親送"]).filter(option => !/自取|面交/.test(option)).join("、")}\n\n實際費用、到貨時間與可用方式由客服依訂單確認。`,
        [
          { label: "查看購物車", text: "查看購買清單" },
          { label: "直接下單", text: "直接下單" },
          { label: "人工客服", text: "我要人工客服" },
        ],
        "service"
      ),
    });
  }

  if (!state.checkout && !state.businessInquiry && !state.merchantOrderInquiry && !state.merchantQuickOrder && !state.consumerCustomQuantityId) {
    if(explicitQuestion){
      rememberProductContext(state,explicitQuestion.product);
      return reply(event.replyToken,productFollowupCard(explicitQuestion.intent,explicitQuestion.product));
    }
  }

  const siteUsage = websiteUsageReply(text);
  if (siteUsage) {
    rememberExplicitProduct(state,text);
    return reply(event.replyToken, websiteUsageCard(siteUsage));
  }

  const websiteIntent = detectWebsiteIntent(text);
  if (websiteIntent === "trial") return reply(event.replyToken, trialCampaignReply());
  if (websiteIntent === "recommend") return reply(event.replyToken, recommendReply());
  if (websiteIntent === "combo") return reply(event.replyToken, comboMenuReply());
  if (websiteIntent === "usage") return reply(event.replyToken, usageChooserReply());
  if (websiteIntent === "price") return reply(event.replyToken, priceCarousel());
  if (websiteIntent === "brand") return reply(event.replyToken, brandStoryReply());
  if (websiteIntent === "faq") return reply(event.replyToken, faqReply());
  if (websiteIntent === "human") return reply(event.replyToken, { type: "flex", altText: "仙加味人工客服", contents: mascotBubble("人工客服｜請直接留言", storeServiceText(), [{ label: "看產品", text: "看產品" }, { label: "查看購物車", text: "查看購買清單" }], "service") });
  if (websiteIntent === "products") return reply(event.replyToken, productMenuReply());

  if (/黃帝內經|內經|食飲有節|飲食有節|起居有常|四時調養|順應四時/.test(text)) {
    return reply(event.replyToken, huangdiNeijingReply());
  }

  if (/品牌故事|四代|鹿角伯|家族傳承|曾祖父|祖父|第三代|第四代/.test(text)) {
    return reply(event.replyToken, brandStoryReply());
  }

  if (text === "官方客服留言") {
    return reply(event.replyToken,textMsg("請直接在這個官方 LINE 對話輸入您的商品、訂單或配送需求，客服會協助確認。",mainQuick()));
  }
  if (/^(聯絡業務|業務聯絡|業務LINE)$/.test(text)) {
    return reply(event.replyToken, flexCard("仙加味｜聯絡業務", "批發採購、合作洽談、大量訂購及特殊需求，可點選下方按鈕加入業務 LINE。商品價格、折扣及正式訂單仍由專人確認。", [{label:"加入業務 LINE",uri:"https://line.me/ti/p/gpgcEZ0HHE"},{label:"官方客服",text:"我要人工客服"}]));
  }
  if (/^(請業務聯絡我|請業務回覆)$/.test(text)) {
    return reply(event.replyToken,textMsg("請直接在本官方 LINE 留下您的稱呼、聯絡方式與需求，我們會由業務人員接續處理。",mainQuick()));
  }
  if (/人工|客服|聯絡/.test(text)) {
    return reply(event.replyToken, flexCard("仙加味｜聯絡我們", "一般商品、訂單及配送可直接在本官方 LINE 留言；批發、合作或大量採購也可以直接聯絡業務。", [{label:"官方 LINE 客服",text:"官方客服留言"},{label:"聯絡業務",uri:"https://line.me/ti/p/gpgcEZ0HHE"},{label:"請業務聯絡我",text:"請業務聯絡我"},{label:"看產品",text:"看產品"}]));
  }


  if (/到貨|現貨|上架|可以買|能買|開放下單|何時出貨|出貨時間|盒子|盒裝/.test(text)) {
    return reply(
      event.replyToken,
      choiceCard("仙加味｜供貨與訂購", `${MIXED_ORDER_NOTICE}\n\n可先選擇產品與數量完成訂購安排；實際出貨時間、配送方式與優惠由客服再協助確認。`, mainQuick())
    );
  }

  // Free deterministic FAQ: answer only specifically matched, reviewed facts.
  // Place after safety/checkout/price/stock/customer contact routes.
  const approvedFaq = matchApprovedFaq(text);
  if (approvedFaq) {
    rememberExplicitProduct(state,text);
    return reply(event.replyToken, choiceCard("仙加味｜常見問題", approvedFaq.text, mainQuick()));
  }

  if (mixedOrUnspecifiedProduct(text)) {
    clearProductContext(state);
    return reply(event.replyToken,choiceCard("您想了解哪款商品？","目前無法從問題判定單一品項，請先選擇商品，不同規格不互相套用。",[
      ...DATA.products.slice(0,8).map(p=>({label:String(p.displayName||p.name).slice(0,20),text:"產品詳情｜"+p.id})),
      {label:"其他商品",text:"看產品"},{label:"人工客服",text:"我要人工客服"}]));
  }

  const product = detectProduct(text);
  if (product) {
    // Do not carry ambiguous multi-product comparisons into later questions.
    const mentions = ownProductMentions(text);
    state.lastProductId = mentions === 1 ? product.id : null;
    state.lastProductAt = Date.now();
    if (/怎麼用|使用方式|食用方式|成分/.test(text)) return reply(event.replyToken, usageReply(product));
    return reply(event.replyToken, { type: "flex", altText: product.displayName, contents: productBubble(product) });
  }

  if (/不知道|怎麼選|推薦|適合哪個/.test(text)) {
    return reply(event.replyToken, recommendReply());
  }

  // Only clear requests for help receive an acknowledgement; casual chat stays silent.
  if (/^(?:你好|您好|哈囉|嗨|hello|hi|在嗎|在不在|方便問一下嗎)[！!。？?\s]*$/i.test(text)) {
    return reply(event.replyToken, choiceCard("您好，需要什麼幫忙？", "請點下方按鈕，也可以直接輸入您的問題。", [
      { label: "看商品", text: "看產品" },
      { label: "常見問題", text: "常見問題" },
      { label: "搜尋商品與問答", text: "搜尋商品與問答" },
      { label: "找客服", text: "人工客服" },
    ]));
  }
  if (!state.checkout && !state.businessInquiry && !state.merchantOrderInquiry && !state.merchantQuickOrder && !state.consumerCustomQuantityId && !state.humanSupportPaused &&
      isShortServiceHint(text)) {
    return reply(event.replyToken,choiceCard("您想了解什麼？","請直接點選項目，不必輸入完整句子。若沒有適合的選項，也可以點選找客服。",[
      {label:"商品與成分",text:"看產品"},{label:"怎麼選商品",text:"幫我推薦"},{label:"食用與料理",text:"使用方式"},
      {label:"價格與訂購",text:"訂購與試喝"},{label:"配送與付款",text:"配送付款"},{label:"找客服",text:"找客服"}]));
  }
  if (/[？?]$|請問|想詢問|有消息了嗎|訂單進度|何時到貨|幫忙確認/.test(text)) {
    return acknowledgeHumanSupport(event, state, text);
  }
  return true;
}

function recordCustomerReplyTiming(event,startedAt,accepted){
  if(!["follow","postback","message"].includes(event?.type))return;
  const endedAt=Date.now();
  const handlerMs=Math.max(0,endedAt-startedAt);
  const eventAt=Number(event?.timestamp);
  // Legacy compatibility timing (includes silent handled events). Consumers
  // requiring provider acknowledgment must use replyObservation.snapshot().
  // Event timestamp includes time waiting for Render to wake, if supplied
  // by LINE. Filter clock skew and stale event redeliveries; this is an
  // approximation up to LINE API acceptance, not a recipient delivery SLA.
  const eventToAckMs=Number.isFinite(eventAt)&&eventAt>0&&eventAt<=endedAt+60000
    &&endedAt-eventAt<=15*60*1000?Math.max(0,endedAt-eventAt):null;
  lastCustomerProcessingMs=handlerMs;
  lastEventToLineAckApproxMs=eventToAckMs;
  lastCustomerEventProcessedAt=new Date(endedAt).toISOString();
  lastCustomerResponseAccepted=accepted===true;
  if((eventToAckMs??handlerMs)>8000)slowCustomerEventCount++;
}

async function handleEvent(event) {
  lastWebhookAt = new Date().toISOString();
  if (!beginWebhookEvent(event)) return Promise.resolve();
  const startedAt=Date.now();

  return replyObservation.observe(event,async()=>{
  try {
    let result;
    if ((event.type === "message" || event.type === "postback") &&
        !isPrivateCustomerEvent(event)) {
      // Never allocate a shared cart or accept personal order fields in groups.
      result = await replyNonPrivateCustomerEvent(event);
    } else if (event.type === "follow") {
      const friendState = isPrivateCustomerEvent(event) ? getState(event.source.userId) : null;
      // LINE marks unblock events explicitly. Missing metadata is not proof of
      // a first-time friend; fail silent rather than repeat the welcome.
      if (!friendState || event.follow?.isUnblocked !== false || friendState.welcomeAttempted) {
        result = true;
      } else {
        friendState.welcomeAttempted = true;
        const claimed = !customerReceipts.enabled() || await customerReceipts.claim("welcome", event.source.userId);
        result = !claimed || await reply(event.replyToken, mascotWelcomeReply());
      }
    } else if (event.type === "postback") {
      result = await handleLegacyPostback(event);
    } else if (event.type === "message") {
      result = await handleMessage(event);
    } else {
      result = true;
    }

    const success = result !== false;
    recordCustomerReplyTiming(event,startedAt,success);
    finishWebhookEvent(event, success);
    return result;
  } catch (error) {
    finishWebhookEvent(event, false);
    // Never place original customer text, SDK response, tokens or stack traces
    // in application logs. Some upstream exceptions contain request bodies.
    const eventStatus=Number(error?.status??error?.response?.status);
    console.error("[XJW_LINE_EVENT_ERROR]", {
      eventType: ["message","postback","follow"].includes(event?.type)?event.type:"other",
      messageType: ["text","image","audio","video","file","location","sticker"].includes(event?.message?.type)?event.message.type:"other",
      category: Number.isInteger(eventStatus)&&eventStatus>=400&&eventStatus<600
        ? "HTTP "+eventStatus : "handler_failed",
    });
    // 事件仍持有有效 replyToken 時嘗試回覆，而不是讓顧客只看到已讀前的沉默。
    if (event?.replyToken && (event?.type === "message" || event?.type === "postback")) {
      try {
        const recovered = await reply(event.replyToken, textMsg(
          "仙加味商品服務暫時發生錯誤，請稍後再輸入「看產品」，或直接留言給人工客服。造成不便敬請見諒。",
          [{ label: "重新看產品", text: "看產品" }, { label: "人工客服", text: "我要人工客服" }]
        ));
        if (recovered) {
          recordCustomerReplyTiming(event,startedAt,true);
          finishWebhookEvent(event, true);
          return true;
        }
      } catch (fallbackError) {
        console.error("[XJW_LINE_EVENT_FALLBACK] generic customer reply could not be confirmed");
      }
    }
    recordCustomerReplyTiming(event,startedAt,false);
    throw error;
  }
  });
}

app.get(supportStats.path, (req, res) => supportStats.readSupportStats(req, res));
app.get("/", (_req, res) => {
  res.json({ ok: true, service: "仙加味 LINE OA", version: VERSION, orderOpen: true });
});

app.get("/healthz", (_req, res) => {
  // Existing Cloudflare heartbeat also refreshes the formally approved
  // public catalog in the background. Health never waits for GitHub.
  const b2bReadiness = require("./business-inquiry-intake");
  b2bReadiness.scheduleReadiness();
  schedulePublicCatalogRefresh();
  res.json({
    ok: true,
    version: VERSION,
    orderOpen: true,
    credentialsConfigured: Boolean(config.channelAccessToken && config.channelSecret),
    ownerAlertConfigured: Boolean(process.env.OWNER_LINE_USER_ID),
    crmConfigured: Boolean(CRM_URL),
    b2bTransport: b2bReadiness.readinessStatus(),
    b2bPersistenceEnabled: process.env.XJW_B2B_PERSIST_ENABLED === "true",
    catalogVersion: DATA.catalogVersion || "",
    mascotVersion: MASCOT_VERSION,
    productCount: DATA.products.length,
    swipeProductCount: new Set([...DATA.products.map(p => p.id), ...publicCatalog.current().map(p => p.id)]).size,
    swipeProductIds: [...new Set([...DATA.products.map(p => p.id), ...publicCatalog.current().map(p => p.id)])],
    deploymentCommit: process.env.RENDER_GIT_COMMIT || null,
    publicProductAuthority: {
      version: require("./assets/data/official-products.json").publicProductMasterVersion || require("./assets/data/official-products.json").version,
      products: DATA.products.map(product => ({ id: product.id, name: product.name, specification: product.specification || product.spec || product.size, usage: product.usage || [], usageAdjustment: product.usageAdjustment || "" })),
    },
    mascotAssetsReady: Object.values(MASCOT_PATHS).every((asset) => Boolean(asset)),
    storeHours: String(DATA.store?.hours || ""),
    storeHolidayNote: String(DATA.store?.holidayNote || ""),
    activeStates: states.size,
    processedWebhookEvents: processedWebhookEvents.size,
    processingWebhookEvents: processingWebhookEvents.size,
    lastWebhookAt,
    lastReplySuccessAt,
    // The old raw SDK error could include private webhook/message context.
    lastReplyErrorPresent:Boolean(lastReplyError),
    lastCustomerProcessingMs,
    lastEventToLineAckApproxMs,
    lastCustomerEventProcessedAt,
    lastCustomerResponseAccepted,
    ...replyObservation.snapshot(),
    slowCustomerEventCount,
    customerReplyFullyDeliveredVerified:false,
    replyClient: "MessagingApiClient",
  });
});

if (config.channelAccessToken && config.channelSecret) {
  app.post("/webhook", line.middleware(config), (req, res) => {
    // 先快速回覆 LINE 200，避免 Render 冷啟動或訊息處理時間造成 webhook 逾時。
    res.json({ ok: true });
    Promise.allSettled((req.body.events || []).map(handleEvent)).then((results) => {
      const failed = results.filter((result) => result.status === "rejected");
      if (failed.length) console.error("LINE 事件處理失敗數：" + failed.length);
    });
  });
} else {
  console.warn("LINE credentials are not configured. Set CHANNEL_ACCESS_TOKEN and CHANNEL_SECRET in the deployment environment.");
  app.post("/webhook", express.json(), (_req, res) => {
    res.status(503).json({ ok: false, error: "LINE credentials are not configured" });
  });
}

require("./erp-publish-bridge").mount(app);

const port = process.env.PORT || 3000;
if (require.main === module) {
  app.listen(port, () => console.log(`仙加味 LINE OA ${VERSION} running on ${port}`));
}

module.exports = {
  app,
  DATA,
  VERSION,
  DRINK_ORDER_NOTICE,
  READY_STOCK_ORDER_NOTICE,
  MIXED_ORDER_NOTICE,
  getProduct,
  orderNoticeForProduct,
  orderNoticeForCombo,
  orderNoticeForCart,
  detectProduct,
  calcItem,
  addCart,
  cartTotal,
  productCarousel,
  productMenuReply,
  purchaseServiceReply,
  priceCarousel,
  recommendReply,
  mascotWelcomeReply,
  mascotBubble,
  comboReply,
  comboMenuReply,
  comboDetailReply,
  comboQtyMenu,
  comboUnitPrice,
  comboPromotionLines,
  addComboCart,
  getCombo,
  usageChooserReply,
  usageReply,
  doctorReferralReply,
  huangdiNeijingReply,
  brandStoryReply,
  faqReply,
  trialCampaignReply,
  trialShippingOptions,
  trialShippingOption,
  startTrialCheckout,
  isSensitiveHealthQuestion,
  validateData,
  sanitizeUserText,
  cleanupExpiredStates,
  qtyMenu,
  cartFlex,
  detectWebsiteIntent,
  beginWebhookEvent,
  finishWebhookEvent,
};



