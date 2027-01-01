"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("./server"), "utf8");
const slice = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, from);
  return source.slice(a, b);
};
const helpers = slice("function quick(items)", "function fallbackReplyText(");
const actions = card => {
  assert.equal(card.type, "flex");
  assert.equal(card.quickReply, undefined);
  assert.ok(card.altText.length <= 400);
  return Array.from(card.contents.footer.contents, button => {
    assert.equal(button.type, "button");
    assert.equal(button.action.type, "message");
    assert.ok(button.action.label.length <= 20);
    return button.action.text;
  });
};
const pagedActions = (cards, expectedGroups) => {
  assert.ok(Array.isArray(cards));
  assert.deepEqual(Array.from(cards, c => c.contents.footer.contents.length), expectedGroups);
  const all = Array.from(cards, (c, i) => {
    assert.equal(c.contents.size, "kilo");
    assert.equal(c.contents.body.backgroundColor, "#F7F4ED");
    assert.ok(c.contents.body.contents[0].text.endsWith(`（${i + 1}/${cards.length}）`));
    return actions(c);
  }).flat();
  assert.equal(new Set(all).size, all.length);
  for (const command of all) assert.ok(cards[0].altText.includes(command), command);
  assert.equal(all.at(-1), "取消合作洽談");
  return all;
};
const context = {
  reply: (_token, message) => message,
  mainQuick: () => [],
  sanitizeUserText: text => text,
  trialCheckoutHold: () => false,
  orderSummary: () => ({ type: "fixture-summary" }),
};
test("retail checkout includes payment and delivery choices on initial and retry screens", async () => {
  const checkout = vm.runInNewContext(helpers + slice("async function continueCheckout(", "// Only a one-to-one LINE chat") + "\ncontinueCheckout", context);
  const draft = { checkout: { step: "phone" } };
  const event = { replyToken: "fixture" };
  const payment = ["現金付款", "匯款", "貨到付款", "取消"];
  const delivery = ["宅配", "7-11賣貨便", "雙北親送", "取消"];
  assert.deepEqual(actions(await checkout(event, draft, "0912345678")), payment);
  assert.deepEqual(actions(await checkout(event, draft, "其他")), payment);
  assert.deepEqual(actions(await checkout(event, draft, "匯款")), delivery);
  assert.deepEqual(actions(await checkout(event, draft, "其他")), delivery);
  assert.deepEqual(actions(await checkout(event, draft, "7-11賣貨便")), ["取消"]);
  assert.equal(draft.checkout.step, "address");
});
test("cooperation reopens choices, preserves the signed confirmation and submits only explicitly", async () => {
  const id = "B2B-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  let saved, forwarded = 0;
  const mocked = {
    ...context,
    process: { env: { XJW_B2B_PERSIST_ENABLED: "true", XJW_B2B_INTAKE_SECRET: "fixture-secret" } },
    require(name) {
      if (name === "./line-source-attribution") return { getRemembered: () => null };
      assert.equal(name, "./business-inquiry-intake");
      return {
        prepareInquiry(inquiry) {
          return inquiry.receiptPayload = { id, category: inquiry.data.category, businessContact: inquiry.data.business, details: inquiry.data.details };
        },
        async accessDraft(op, actor, _options, args) {
          assert.equal(actor, "fixture-only");
          if (op === "save-draft") { saved = args.payload; return saved; }
          if (op === "load-draft") return { payload: saved };
          if (op === "discard-draft") { saved = null; return true; }
          assert.fail(op);
        },
        async persistAndNotify() { forwarded++; return { ok: true }; },
      };
    },
    withLineLoadingIndicator: (_event, f) => f(),
  };
  const business = vm.runInNewContext(helpers + "\n(async function(event,state,text){" + slice("  const businessNavigation =", "  // 商品目錄更新不可阻擋") + "\n})", mocked);
  const state = {};
  const event = { replyToken: "offline", source: { userId: "fixture-only" } };
  const enter = text => business(event, state, text);
  const opening = await enter("商家合作");
  const categoryActions = pagedActions(opening, [3, 3, 2]);
  assert.deepEqual(categoryActions, [
    "合作類型｜批發採購", "合作類型｜經銷", "合作類型｜通路寄賣",
    "合作類型｜產品開發", "合作類型｜鹿角原料", "合作類型｜品牌異業",
    "合作類型｜其他合作", "取消合作洽談",
  ]);
  assert.deepEqual(pagedActions(await enter("繼續合作洽談"), [3, 3, 2]), categoryActions);
  assert.deepEqual(pagedActions(await enter("不在選單"), [3, 3, 2]), categoryActions);
  await enter("合作類型｜批發採購");
  const beforeNav = JSON.stringify(state);
  assert.equal(await enter("查看購買清單"), undefined);
  assert.equal(await enter("常見問題"), undefined);
  assert.equal(await enter("問答｜配送"), undefined);
  assert.equal(await enter("申請試喝"), undefined);
  assert.deepEqual(actions(await enter("返回主選單")), ["繼續合作洽談", "看產品", "取消合作洽談"]);
  assert.deepEqual(actions(await enter("試喝配送｜shop")), ["繼續合作洽談", "取消合作洽談"]);
  assert.equal(JSON.stringify(state), beforeNav);
  const detailActions = pagedActions(await enter("測試商家／以 LINE 聯絡"), [3, 3, 1]);
  assert.deepEqual(detailActions, [
    "合作需求｜了解商品", "合作需求｜索取報價", "合作需求｜批量採購",
    "合作需求｜寄賣通路", "合作需求｜品牌合作", "合作需求｜其他", "取消合作洽談",
  ]);
  assert.deepEqual(pagedActions(await enter("繼續合作洽談"), [3, 3, 1]), detailActions);
  const confirmed = await enter("合作需求｜索取報價");
  const command = "確認送出合作洽談｜" + id;
  assert.equal(actions(confirmed)[0], command);
  assert.ok(!confirmed.altText.includes(id) && !confirmed.altText.includes("測試商家"));
  assert.deepEqual(actions(await enter("繼續合作洽談")), actions(confirmed));
  assert.deepEqual(actions(await enter("這尚未確認")), actions(confirmed));
  assert.equal(forwarded, 0);
  assert.match((await enter(command)).text, /已收到合作洽談/);
  assert.equal(forwarded, 1);
  assert.equal(state.businessInquiry, undefined);
});
test("return from custom consumer quantity works without modifying the cart", async () => {
  const input = vm.runInNewContext(helpers + '\n(async function(event,state,text){' + slice("  // 一般客人固定數量", "  const addComboMatch") + '\n})', {
    ...context,
    getProduct: id => ({ id, name: "測試品", unit: "罐", spec: "30cc" }),
    orderUnit: () => "罐",
    qtyMenu: p => ({ type: "standard-quantity", id: p.id }),
  });
  const state = { cart: ["unchanged"] };
  const event = { replyToken: "offline" };
  assert.deepEqual(actions(await input(event, state, "自訂數量｜fixture")), ["選擇數量｜fixture", "取消自訂數量"]);
  assert.equal(state.consumerCustomQuantityId, "fixture");
  assert.equal((await input(event, state, "選擇數量｜fixture")).type, "standard-quantity");
  assert.equal(state.consumerCustomQuantityId, undefined);
  assert.deepEqual(state.cart, ["unchanged"]);
});

test("checkout resumes at the current field and never retries an uncertain trial", () => {
  const navigation = vm.runInNewContext(helpers + slice("function checkoutNavigationReply(", "async function saveCRM(") + "\ncheckoutNavigationReply", {
    ...context,
    trialCheckoutHold: state => state.checkout?.crmUncertain ? state.checkout : null,
    trialCheckoutHoldReply: () => ({ type: "uncertain-hold" }),
    faqTopicReply: id => ({ type: "fixture-faq", id }),
  });
  const state = { checkout: { step: "payment", phone: "0900000000" }, cart: ["unchanged"] };
  const snapshot = JSON.stringify(state);
  assert.deepEqual(actions(navigation(state, "返回主選單")), ["繼續填寫", "取消", "我要人工客服"]);
  assert.deepEqual(actions(navigation(state, "繼續填寫")), ["現金付款", "匯款", "貨到付款", "取消"]);
  assert.equal(navigation(state, "FAQ｜配送").id, "配送");
  assert.equal(JSON.stringify(state), snapshot);
  const held = { checkout: { step: "confirm", crmUncertain: true, trial: true } };
  assert.equal(navigation(held, "返回主選單").type, "uncertain-hold");
  assert.equal(navigation(held, "繼續填寫").type, "uncertain-hold");
});

test("merchant quick quotation needs the latest reviewed list and suppresses double taps", async () => {
  let pushes = 0, settle;
  const fixtureId = "test-merchant";
  const quickOrder = vm.runInNewContext(helpers + "\n(async function(event,state,text){" +
    slice("  const approvedMerchantIds =", "  // 全域導覽指令") + "\n})", {
    ...context, process: { env: { XJW_APPROVED_MERCHANT_LINE_IDS: fixtureId } },
    DATA: { products: [{ id: "p", name: "測試商品", unit: "罐" }] },
    require, orderUnit: p => p.unit, withLineLoadingIndicator: (_event, run) => run(),
    ownerAlert: { pushOwnerAlert: () => { pushes++; return new Promise(resolve => { settle = resolve; }); } },
  });
  const state = {};
  const event = { replyToken: "offline", source: { userId: fixtureId } };
  const run = text => quickOrder(event, state, text);
  assert.equal((await quickOrder({ source: { userId: "other" } }, {}, "商家採購")), undefined);
  assert.deepEqual(actions(await run("商家採購")), ["商採商品｜p", "商採清單", "取消商採快捷"]);
  await run("商採商品｜p");
  await run("商採數量｜1");
  const oldConfirm = actions(await run("商採清單"))[0];
  assert.equal(actions(await run("商採確認送出"))[0], oldConfirm);
  assert.equal(pushes, 0);
  await run("商採商品｜p");
  await run("商採數量｜5");
  const latest = actions(await run(oldConfirm))[0];
  assert.notEqual(latest, oldConfirm);
  assert.equal(pushes, 0);
  const pending = run(latest);
  assert.equal(pushes, 1);
  for (const input of [latest, "取消商採快捷", "商家採購"]) {
    assert.match((await run(input)).text, /正在確認中/);
  }
  assert.equal(pushes, 1);
  settle(false);
  assert.deepEqual(actions(await pending), ["我要人工客服", "商採清單"]);
  assert.equal(state.merchantQuickOrder.items[0].qty, 6);
  const retry = run(actions(await run("商採清單"))[0]);
  settle(true);
  assert.match((await retry).text, /尚未成立正式訂單/);
  assert.match((await run(latest)).text, /已結束/);
  assert.equal(pushes, 2);
});

test("FAQ topics expose usage and return buttons without removing existing actions", () => {
  const faq = vm.runInNewContext(helpers + slice("function mascotBubble(", "function mascotWelcomeReply()") +
    slice("const APPROVED_FAQ =", "function detectProduct(") + "\n({ faqReply, faqTopicReply })", {
    require: () => ({entries: []}),
    MASCOT_PATHS: {faq: "fixture-faq.png"},
    absoluteUrl: path => "https://ts15825868.github.io/xianjiawei/" + path,
  });
  const menu = faq.faqReply();
  assert.deepEqual(actions(menu), ["FAQ｜商品與規格", "FAQ｜價格與優惠", "FAQ｜配送與付款", "FAQ｜其他品牌商品", "我要人工客服", "搜尋商品與問答"]);
  assert.equal(menu.contents.footer.contents[0].action.label, "商品規格與用法");
  const priceCard = faq.faqTopicReply("價格與優惠");
  assert.equal(priceCard.contents.footer.contents[0].action.label, "查看價格與優惠");
  // Both legacy texts still reach the same price carousel. Only the redundant visible CTA is removed.
  const priceRoute = vm.runInNewContext("(function(text){ const reply=(_token,result)=>result, event={replyToken:'fixture'}, priceCarousel=()=>'price-carousel';" +
    slice("  if (/^(價格方案|價格|售價|價錢|多少錢|優惠)$/.test(text))", "  if (/購物車|購買清單|查看購買清單/.test(text))") + "\n})");
  assert.equal(priceRoute("優惠"), "price-carousel");
  assert.equal(priceRoute("價格方案"), "price-carousel");
  const old = {
    "商品與規格": ["看產品", "使用方式", "丹參茶包系列"],
    "價格與優惠": ["價格方案"],
    "配送與付款": ["配送付款"],
    "其他品牌商品": ["其他廠牌"],
  };
  for (const [topic, commands] of Object.entries(old)) {
    const card = faq.faqTopicReply(topic);
    assert.deepEqual(actions(card), [...commands, "常見問題", "我要人工客服"]);
    assert.match(card.altText, /輸入「常見問題」/);
    assert.equal(card.contents.hero.aspectMode, "fit");
    const description = card.contents.body.contents[1].text;
    assert.ok(description.includes("\n\n"));
    assert.ok(!description.includes("\\n"));
  }
  assert.deepEqual(actions(faq.faqTopicReply("無效分類")), actions(menu));
});
test("usage guide preserves its five product and content navigation choices", () => {
  const url = path => "https://ts15825868.github.io/xianjiawei/" + path;
  const guide = vm.runInNewContext(helpers + slice("function mascotBubble(", "function mascotWelcomeReply()") +
    slice("function usageChooserReply()", "function healthQuestionIntakeReply()") + "\nusageChooserReply", {
    DATA: {products: [{id:"fixture",displayName:"測試商品",usage:["使用方式"], ingredients:["成分"]}]},
    MASCOT_PATHS: {welcome:"fixture.png"}, mascotPoseForTitle: () => "welcome",
    absoluteUrl: url, orderNoticeForProduct: () => "測試",
  });
  const card = guide();
  const opening = card.contents.contents[0];
  assert.deepEqual(Array.from(opening.footer.contents, button => button.action.label), ["看產品","幫我推薦","人工客服","認識成分","看家常食譜"]);
  assert.equal(opening.footer.contents[4].action.uri, url("recipes.html"));
  assert.equal(opening.footer.contents[3].action.uri, url("ingredients.html"));
  assert.equal(card.contents.contents[1].footer.contents[0].action.text, "選擇數量｜fixture");
});

test("ordinary service, stock and approved FAQ replies expose persistent card choices", async () => {
  const local = {...context, reply: (_token,payload)=>payload, MIXED_ORDER_NOTICE:"合規交期測試",
    matchApprovedFaq: text=>text==="核准問答"?{text:"核准問答內容"}:null};
  // Extract actual early and late handler branches; no live SDK or customer data.
  const early = vm.runInNewContext(helpers+"\n(async function(event,text){"+
    slice("  const serviceReply = serviceInquiryReply(text);","  // Acknowledgements and small talk")+
    "return null;})",local);
  const event={replyToken:"fixture-only"};
  for(const question of ["可以自取嗎","請問營業時間","仙加味地址在哪裡"]){
    const card=await early(event,question);
    assert.deepEqual(actions(card),["看產品","訂購與試喝","常見問題","找客服"]);
    assert.equal(card.contents.body.contents[0].text,"仙加味｜門市與商品諮詢");
  }
  assert.equal(await early(event,"您好"),null);
  const late=vm.runInNewContext(helpers+slice("function shortProductFollowup(","async function handleMessage(event)")+"\n(async function(event,text){const state={};"+
    slice("  if (/到貨|現貨|上架|可以買|能買|開放下單|何時出貨|出貨時間|盒子|盒裝/.test(text))","  const product = detectProduct(text);")+
    "return null;})",{...local, mainQuick: undefined});
  const expected=["申請試喝","看產品","幫我推薦","怎麼使用","常見問題","查看購買清單","我要人工客服"];
  const stock=await late(event,"目前有現貨嗎");
  const faq=await late(event,"核准問答");
  assert.deepEqual(actions(stock),expected);
  assert.deepEqual(actions(faq),expected);
  assert.match(stock.contents.body.contents[1].text,/合規交期測試/);
  assert.equal(faq.contents.body.contents[1].text,"核准問答內容");
  assert.equal(await late(event,"未辨識問題"),null);
});

test("common customer-service cards use a quiet, readable brand palette", () => {
  const cards = vm.runInNewContext(helpers + "\n({ flexCard, choiceCard })");
  const actions = [{label:"查看商品",text:"看產品"},{label:"人工客服",text:"我要人工客服"}];
  const basic = cards.flexCard("仙加味｜人工客服", "一般商品與訂單請直接留言。", actions);
  const menu = cards.choiceCard("您好，需要什麼幫忙？", "請點選項目。", actions);
  for (const card of [basic,menu]) {
    assert.equal(card.contents.body.backgroundColor, "#F7F4ED");
    assert.equal(card.contents.body.contents[0].color, "#0B1F3B");
    assert.equal(card.contents.body.contents[1].color, "#333333");
    assert.equal(card.contents.footer.backgroundColor, "#E8EDF2");
    assert.deepEqual(Array.from(card.contents.footer.contents, button => button.action.text), ["看產品","我要人工客服"]);
  }
  assert.equal(basic.contents.footer.contents[0].style, "primary");
  assert.equal(basic.contents.footer.contents[0].color, "#0B1F3B");
  assert.equal(basic.contents.footer.contents[1].style, "secondary");
  assert.ok(menu.contents.footer.contents.every(button => button.style === "secondary"));
});
