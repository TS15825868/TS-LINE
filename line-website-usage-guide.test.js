"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { websiteUsageReply } = require("./line-website-usage-guide");

test("exact customer requests open the right official page", () => {
  const cases = {
    "料理搭配":"recipes.html", "看成分":"ingredients.html#ingredient-role-guide", "成分用途":"ingredients.html#ingredient-role-guide",
    "查原料":"hanfang-baike.html#complete-ingredient-index", "葡萄糖胺是什麼？":"hanfang-baike.html#ingredient-glucosamine",
    "鯊魚軟骨素":"hanfang-baike.html#ingredient-shark-cartilage",
    "怎麼燉湯？":"recipes.html#xjw-recipes-part-2", "泡茶做法":"recipes.html#tea-timing",
    "電鍋怎麼用？":"recipes.html#steam-a-bowl", "使用指南":"guide.html",
    "龜鹿膏可以一起煮嗎？":"recipes.html#recipe-paste-drink", "龜鹿膏可以直接一起煮嗎？":"recipes.html#recipe-paste-drink", "四珍寶何時下鍋":"recipes.html#stew-with-blocks", "二珍寶、四珍寶膏湯塊怎麼加進湯？":"recipes.html#stew-with-blocks",
    "家庭份怎麼煮湯":"recipes.html#xjw-recipes-part-2"
  };
  for (const [input,page] of Object.entries(cases)) {
    const result=websiteUsageReply(input);
    assert.equal(result.items[0].uri, "https://ts15825868.github.io/xianjiawei/"+page);
    assert.equal(result.items.length,3);
    assert.deepEqual(result.items[2],{label:"人工客服",text:"我要人工客服"});
  }
});
test("official recipe inquiry answers first and opens the existing product chooser", () => {
  const entry = "我從官網料理頁進來，想詢問產品料理與沖泡方式。";
  const result = websiteUsageReply(entry);
  assert.deepEqual(result.items[0], { label: "選商品看用法", text: "使用方式" });
  for (const product of ["龜鹿飲", "龜鹿膏", "鹿茸粉"]) assert.ok(result.text.includes(product));
  assert.equal(result.items[1].uri, "https://ts15825868.github.io/xianjiawei/recipes.html");
  assert.deepEqual(result.items[2], { label: "人工客服", text: "我要人工客服" });
  const server = fs.readFileSync(require.resolve("./server"), "utf8");
  assert.match(server, /\^\(怎麼使用\|使用方式\|食用方式\|產品怎麼用\)\$\/\.test\(text\)\) \{\s*return reply\(event\.replyToken, usageChooserReply\(\)\);/u);
  assert.equal(websiteUsageReply(entry + "我要訂購"), null);
  assert.deepEqual(websiteUsageReply(entry, { inForm: true }), websiteUsageReply("料理搭配"));
});

test("do not intercept product, buying, medical, or casual chat", () => {
  for (const s of ["搭配組合","使用方式","我要人工客服","合作洽談","龜鹿膏怎麼用","查看購買清單","試喝","孕婦可以怎麼泡茶","突然喘不過氣，電鍋怎麼用","怎麼泡茶順便訂購","龜鹿膏可以一起煮嗎順便訂購","孕婦可以加龜鹿膏煮湯嗎","葡萄糖胺可以治療關節痛嗎","我要買鯊魚軟骨素","好的"]) {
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

test("real message handler treats recipe shortcuts as read-only during any active form", async () => {
  const { runInNewContext } = require("node:vm");
  const source = fs.readFileSync(require.resolve("./server"), "utf8");
  const slice = (start, end) => {
    const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
    assert.ok(a >= 0 && b > a, start);
    return source.slice(a, b);
  };
  const ownerSource=fs.readFileSync(require.resolve("./line-owner-alert-runtime"),"utf8");
  const mixedHumanGuard=runInNewContext(ownerSource.slice(ownerSource.indexOf("function isMixedHumanSupportRequest("),ownerSource.indexOf("// LINE may redeliver"))+"\nisMixedHumanSupportRequest");
  const helpers = slice("function quick(items)", "function fallbackReplyText(");
  const handler = slice("function isAfterSalesSupportRequest(", "function recordCustomerReplyTiming(");
  const cases = [
    { checkout: { step: "name", trial: true } },
    { checkout: { step: "name" } },
    { businessInquiry: { step: "business", data: {} } },
    { businessInquiry: { step: "details", data: {} } },
    { merchantOrderInquiry: { step: "contact", data: {} } },
    { merchantQuickOrder: { items: [], awaitingCustomQuantity: true } },
    { consumerCustomQuantityId: "drink30" },
  ];
  const entry = { normalizeProductEntry: v => v, normalizeBusinessEntry: v => v, isCheckoutWebsitePrefill: () => false };
  for (const fixture of cases) {
    for (const input of ["怎麼泡茶？", "我從官網料理頁進來，想詢問產品料理與沖泡方式。", "看成分", "葡萄糖胺是什麼", "鯊魚軟骨素", "龜鹿膏可以一起煮嗎？", "二珍寶怎麼加湯", "二珍寶、四珍寶膏湯塊怎麼加進湯？", "四珍寶可以跟排骨湯一起煮嗎？", "請問，龜鹿膏可以直接跟雞湯一起煮嗎？"]) {
      const state = structuredClone(fixture);
      const sent = [];
      const send = runInNewContext(helpers + handler + "\nhandleMessage", {
        require(request) {
          assert.equal(request, "./line-source-attribution");
          return entry;
        },
        sanitizeUserText: v => v.trim(),
        serviceInquiryReply: () => null,
        ownerAlert: { isMixedHumanSupportRequest: mixedHumanGuard },
        getState: () => state,
        getProduct: id => id === "guilu-gao" ? { id, displayName: "龜鹿膏" } : null,
        websiteUsageReply,
        reply: (token, body) => { sent.push([token, body]); return true; },
        process: { env: {} }, DATA: { products: [] }, mainQuick: () => [],
        ...require("./medical-referral-policy"), checkoutNavigationReply: () => null,
        continueCheckout: () => assert.fail("a recipe shortcut was passed to checkout as form input"),
      });
      assert.equal(await send({ message: { type: "text", text: input }, source: { userId: "fixture-only" }, replyToken: "offline" }), true);
      assert.deepEqual(state, fixture);
      assert.equal(sent.length, 1);
      assert.equal(sent[0][0], "offline");
      const body = sent[0][1];
      assert.equal(body.type, "flex");
      assert.equal(body.quickReply, undefined);
      const description = body.contents.body.contents[1].text;
      assert.match(description, /這則訊息未填入表單/);
      assert.ok(body.altText.includes(description));
      assert.ok(body.altText.length <= 400);
      const actions = body.contents.footer.contents.map(button => button.action);
      assert.equal(actions.length, 3);
      assert.equal(actions[0].uri, websiteUsageReply(input, { inForm: true }).items[0].uri);
      assert.equal(actions[2].text, "我要人工客服");
    }
  }
});

test("ingredient shortcuts cross-link the new website glossary and browser without making a health claim", () => {
  const tips = websiteUsageReply("看成分");
  assert.match(websiteUsageReply("葡萄糖胺是什麼").text, /小分子/);
  assert.match(websiteUsageReply("鯊魚軟骨素是什麼").text, /長鏈.*外盒/);
  assert.equal(tips.items[1].uri, "https://ts15825868.github.io/xianjiawei/hanfang-baike.html#complete-ingredient-index");
  for (const text of ["葡萄糖胺是什麼", "鯊魚軟骨素是什麼"]) {
    const result = websiteUsageReply(text);
    assert.equal(result.items[1].uri, tips.items[0].uri);
    assert.doesNotMatch(result.text, /改善關節|修復軟骨|補鈣|吸收鈣|補充膠原蛋白/);
  }
});

test("stew answers keep both paste methods and distinguish the partner soup blocks", () => {
  const paste = websiteUsageReply("龜鹿膏怎麼加湯").text;
  assert.match(paste, /跟湯一起煮.*先盛一碗.*溫熱湯.*照自己的習慣.*依包裝.*不按人頭倍增/);
  const blocks = websiteUsageReply("二珍寶和四珍寶要一起加嗎").text;
  assert.match(blocks, /選一款.*滾後撇沫.*轉小火.*依包裝.*家庭鍋不把單碗用量按人頭乘/);
  assert.doesNotMatch(blocks, /龜鹿膏|療效|改善/);
  assert.match(websiteUsageReply("怎麼燉湯").text, /一人份與家庭份.*煮小鍋也要把肉煮熟/);
});

test("natural cooking questions get the paste answer without catching unrelated intent", () => {
  const expected = websiteUsageReply("龜鹿膏怎麼加湯");
  for (const input of [
    "請問，龜鹿膏可以直接跟雞湯一起煮嗎？", "龜鹿膏能跟雞腿湯一起煮嗎", "龜鹿膏可以加到排骨湯嗎",
    "龜鹿膏可不可以跟湯一起煮", "雞腿湯能加龜鹿膏嗎？", "龜鹿膏怎麼加進雞湯", "龜鹿膏煮湯要最後加嗎",
  ]) assert.deepEqual(websiteUsageReply(input), expected, input);
  for (const input of [
    "孕婦龜鹿膏能跟雞腿湯一起煮嗎", "龜鹿膏可以加到排骨湯嗎順便訂購",
    "龜鹿膏可以直接跟雞湯一起煮嗎多少錢", "龜鹿膏怎麼用",
  ]) assert.equal(websiteUsageReply(input), null, input);
});

test("partner soup block FAQ accepts official website wording and ordinary phrasing without intercepting unrelated intent", () => {
  const expected = websiteUsageReply("二珍寶怎麼加湯");
  for (const input of [
    "二珍寶、四珍寶膏湯塊怎麼加進湯？", "二珍寶怎麼加進雞湯？",
    "四珍寶可以跟排骨湯一起煮嗎？", "請問，四珍寶如何加進雞腿湯？",
    "二珍寶和四珍寶可以跟雞湯一起煮嗎？",
  ]) assert.deepEqual(websiteUsageReply(input), expected, input);
  for (const input of [
    "孕婦四珍寶可以跟排骨湯一起煮嗎？", "二珍寶怎麼加進雞湯順便訂購",
    "四珍寶可以跟排骨湯一起煮嗎多少錢", "二珍寶和四珍寶可以治療關節痛嗎",
  ]) assert.equal(websiteUsageReply(input), null, input);
});


test("ordinary website FAQ route renders durable card actions and plain-text fallback", async () => {
  const { runInNewContext } = require("node:vm");
  const source = fs.readFileSync(require.resolve("./server"), "utf8");
  const from = source.indexOf("function quick(items)");
  const to = source.indexOf("function fallbackReplyText(");
  const route = source.indexOf("const siteUsage = websiteUsageReply(text);");
  const end = source.indexOf("const websiteIntent = detectWebsiteIntent(text);", route);
  for (const input of ["看成分","查原料","葡萄糖胺","鯊魚軟骨素","料理搭配","龜鹿膏怎麼加湯","二珍寶怎麼加湯","怎麼燉湯","怎麼泡茶","電鍋怎麼用","使用指南","我從官網料理頁進來，想詢問產品料理與沖泡方式。"]) {
    const body = runInNewContext(source.slice(from, to) + source.slice(source.indexOf("function shortProductFollowup("),source.indexOf("async function handleMessage(event)")) + "\n(async function(event,text){const state={};" + source.slice(route,end) + "})", {
      websiteUsageReply, reply: (_token, body) => body, detectProduct:()=>null,getProduct:()=>null,
    });
    await assertCard(body, input);
  }
  async function assertCard(run, input) {
    const card = await run({replyToken:"offline"},input);
    const content = websiteUsageReply(input);
    assert.equal(card.type,"flex");
    assert.equal(card.quickReply,undefined);
    assert.equal(card.contents.body.contents[1].text, content.text);
    assert.ok(card.altText.includes(content.text));
    assert.ok(card.altText.length <= 400);
    const actions = Array.from(card.contents.footer.contents, b => ({...b.action}));
    assert.deepEqual(actions, content.items.map(i=>i.uri?{type:"uri",label:i.label,uri:i.uri}:{type:"message",label:i.label,text:i.text}));
  }
});
