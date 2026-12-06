"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { websiteUsageReply } = require("./line-website-usage-guide");

test("exact customer requests open the right official page", () => {
  const cases = {
    "料理搭配":"recipes.html", "我從官網料理頁進來，想詢問產品料理與沖泡方式。":"recipes.html",
    "怎麼燉湯？":"recipes.html#xjw-recipes-part-2", "泡茶做法":"recipes.html#tea-timing",
    "電鍋怎麼用？":"recipes.html#steam-a-bowl", "使用指南":"guide.html"
  };
  for (const [input,page] of Object.entries(cases)) {
    const result=websiteUsageReply(input);
    assert.equal(result.items[0].uri, "https://ts15825868.github.io/xianjiawei/"+page);
    assert.equal(result.items.length,3);
    assert.deepEqual(result.items[2],{label:"人工客服",text:"我要人工客服"});
  }
});
test("do not intercept product, buying, medical, or casual chat", () => {
  for (const s of ["搭配組合","使用方式","我要人工客服","合作洽談","龜鹿膏怎麼用","查看購買清單","試喝","孕婦可以怎麼泡茶","突然喘不過氣，電鍋怎麼用","怎麼泡茶順便訂購","好的"]) {
    assert.equal(websiteUsageReply(s),null,s);
  }
});
test("safety, cart, combo, and product chooser still run before the route", () => {
  const text=fs.readFileSync(require.resolve("./server"),"utf8");
  const i=text.indexOf("const siteUsage = websiteUsageReply(text);");
  assert.ok(i>0);
  for (const marker of ["if (isEmergencyHealthQuestion(text))","if (isSensitiveHealthQuestion(text))","const usageMatch =","return reply(event.replyToken, comboMenuReply());","return reply(event.replyToken, usageChooserReply());"]) {
    const j=text.indexOf(marker,text.indexOf("async function handleMessage(event)"));
    assert.ok(j>0&&j<i,marker);
  }
  assert.ok(i<text.indexOf("const websiteIntent = detectWebsiteIntent(text);"));
});
