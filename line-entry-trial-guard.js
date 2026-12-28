"use strict";

/**
 * LINE OA 入口試喝守門 v13
 * - 新好友 Webhook 歡迎卡第一層固定為：申請試喝／看產品／幫我推薦／搜尋商品與問答／找客服。
 * - 歡迎 Hero 使用 2026-08-24 使用者確認的正式小老闆＋小鹿＋小烏龜歡迎圖。
 * - 圖片本體由安全拆分 payload 組回完整 JPEG，避免 GitHub Connector 截斷二進位檔。
 * - Hero 使用新版本 query 強制 LINE 重新抓圖，避免沿用舊白圖快取。
 * - 不修改 Rich Menu、不更動產品價格、產品圖或試喝規格。
 */
const line = require("@line/bot-sdk");

const VERSION = "20261229-entry-trial-v13-final-welcome-search";
const WELCOME_PATTERN = /歡迎來到仙加味/;
const FORMAL_WELCOME_HERO_URL =
  "https://ts-line.onrender.com/mascot/welcome-hd.jpg?v=20260824-final-welcome-v3";
const FORMAL_WELCOME_DESCRIPTION =
  "您好，歡迎來到仙加味。\n想找商品，點「看產品」或「幫我推薦」；點「搜尋商品與問答」也能快速查找。\n想先試喝，點「申請試喝」先看內容、運費與申請條件。\n需要真人協助，點「找客服」，選擇想詢問的項目。";

function collectText(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, out);
    return out;
  }
  if (node.type === "text" && node.text) out.push(String(node.text));
  for (const [key, value] of Object.entries(node)) {
    if (key === "action" || /^xjw/i.test(key)) continue;
    collectText(value, out);
  }
  return out;
}

function button(label, text, primary = false) {
  return {
    type: "button",
    style: primary ? "primary" : "secondary",
    ...(primary ? { color: "#7B1E1E" } : {}),
    action: { type: "message", label, text },
  };
}

function welcomeButtons() {
  return [
    button("申請試喝", "申請試喝", true),
    button("看產品", "看產品"),
    button("幫我推薦", "幫我推薦"),
    button("搜尋商品與問答", "搜尋商品與問答"),
    button("找客服", "找客服"),
  ];
}

function applyFormalWelcomeHero(bubble) {
  if (!bubble || bubble.type !== "bubble") return bubble;
  bubble.hero = {
    type: "image",
    url: FORMAL_WELCOME_HERO_URL,
    size: "full",
    aspectRatio: "4:3",
    aspectMode: "fit",
    backgroundColor: "#F7F4ED",
  };
  return bubble;
}

function applyFormalWelcomeCopy(bubble) {
  if (!bubble || bubble.type !== "bubble") return bubble;
  bubble.body = {
    type: "box",
    layout: "vertical",
    spacing: "md",
    contents: [
      { type: "text", text: "歡迎來到仙加味", weight: "bold", size: "xl", color: "#7B1E1E", wrap: true },
      { type: "text", text: FORMAL_WELCOME_DESCRIPTION, size: "sm", color: "#555555", wrap: true },
    ],
  };
  return bubble;
}

function normalizeWelcomeBubble(bubble, force = false) {
  if (!bubble || bubble.type !== "bubble") return bubble;
  const text = collectText([bubble.header, bubble.body].filter(Boolean)).join("\n");
  if (!force && !WELCOME_PATTERN.test(text)) return bubble;
  applyFormalWelcomeHero(bubble);
  applyFormalWelcomeCopy(bubble);
  if (!bubble.footer || bubble.footer.type !== "box") {
    bubble.footer = { type: "box", layout: "vertical", spacing: "sm", contents: [] };
  }
  bubble.footer.layout = "vertical";
  bubble.footer.spacing = "sm";
  bubble.footer.contents = welcomeButtons();
  return bubble;
}

function normalizeWelcomeMessage(message) {
  if (!message || typeof message !== "object") return message;
  if (message.type === "flex" && WELCOME_PATTERN.test(String(message.altText || ""))) {
    const contents = message.contents;
    if (contents?.type === "bubble") normalizeWelcomeBubble(contents, true);
  }
  return message;
}

function walk(node) {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) {
    for (const item of node) walk(item);
    return node;
  }
  normalizeWelcomeMessage(node);
  if (node.type === "bubble") normalizeWelcomeBubble(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "action" || /^xjw/i.test(key)) continue;
    walk(value);
  }
  return node;
}

const Client = line?.messagingApi?.MessagingApiClient;
if (Client?.prototype?.replyMessage && !Client.prototype.__xjwEntryTrialGuardInstalledV11) {
  const previous = Client.prototype.replyMessage;
  Client.prototype.replyMessage = function xjwEntryTrialReplyV11(payload) {
    walk(payload?.messages);
    return previous.call(this, payload);
  };
  Object.defineProperty(Client.prototype, "__xjwEntryTrialGuardInstalledV11", { value: true, enumerable: false });
}

module.exports = {
  VERSION,
  WELCOME_PATTERN,
  FORMAL_WELCOME_HERO_URL,
  FORMAL_WELCOME_DESCRIPTION,
  collectText,
  button,
  welcomeButtons,
  applyFormalWelcomeHero,
  applyFormalWelcomeCopy,
  normalizeWelcomeBubble,
  normalizeWelcomeMessage,
  walk,
};
