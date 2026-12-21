"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const source=fs.readFileSync(require("node:path").join(__dirname,"server.js"),"utf8");
const support=source.slice(source.indexOf("async function acknowledgeHumanSupport("),source.indexOf("async function handleMessage(event)"));
const message=source.slice(source.indexOf("async function handleMessage(event)"),source.indexOf("function recordCustomerReplyTiming("));
assert.ok(message.length>1000);
assert.doesNotMatch(message,/您好，歡迎來到仙加味/);
assert.match(message,/if \(event\.message\.type !== "text"\) \{[\s\S]*?return true;/);
assert.match(message,/return true;\s*\}\s*$/);
assert.match(source,/event\.follow\?\.isUnblocked !== false \|\| friendState\.welcomeAttempted/);
assert.match(source,/friendState\.welcomeAttempted = true;\s*const claimed = !customerReceipts\.enabled\(\) \|\| await customerReceipts\.claim\("welcome", event\.source\.userId\);\s*result = !claimed \|\| await reply\(event\.replyToken, mascotWelcomeReply\(\)\)/);
assert.match(message,/text === "訂購與試喝"/);
console.log("PASS ordinary chat and attachments remain silent; follow welcome and explicit service routes preserved");

assert.match(support,/state\.lastHumanWaitAt<60\*60\*1000/);
assert.match(support,/customerReceipts\.claim\("human_wait", event\.source\.userId\)/);
assert.match(support,/將由專人接續回覆/);

assert.match(message,/Date\.now\(\)-state\.lastProductAt < 30\*60\*1000/);
assert.match(message,/mentions === 1 \? product\.id : null/);
assert.match(message,/!state\.businessInquiry && !state\.merchantOrderInquiry && !state\.merchantQuickOrder/);

const { runInNewContext } = require("node:vm");
const supportRoute = source.slice(source.indexOf("function isAfterSalesSupportRequest("), source.indexOf("async function handleMessage(event)"));
const calls = { claims: 0, replies: 0, logged: 0 };
const routes = runInNewContext(supportRoute + "\n({ isAfterSalesSupportRequest, acknowledgeHumanSupport })", {
  supportTopics: { record: async () => { calls.logged++; } },
  customerReceipts: { enabled: () => true, claim: async () => { calls.claims++; return calls.claims === 1; } },
  reply: async () => { calls.replies++; return true; },
  textMsg: text => ({type:"text", text}),
});
for (const input of ["退款", "我要退款", "想退貨", "請協助換貨。", "查訂單", "我的訂單還沒收到", "查出貨進度"]) assert.equal(routes.isAfterSalesSupportRequest(input), true, input);
for (const input of ["取消", "查看購買清單", "這個能退款嗎", "我想買龜鹿膏", "訂購與試喝", "你好"]) assert.equal(routes.isAfterSalesSupportRequest(input), false, input);
const explicitSupport = message.indexOf("if (isAfterSalesSupportRequest(text)) return acknowledgeHumanSupport(event, state, text);");
assert.ok(explicitSupport > 0 && explicitSupport < message.indexOf("// Exact recipe shortcuts"), "售後文字不能填入進行中的表單");
(async () => {
  const event = { webhookEventId: "synthetic", source: { userId: "synthetic" } };
  const state = { checkout: { step: "address" } };
  await routes.acknowledgeHumanSupport(event, state, "我要退款");
  await routes.acknowledgeHumanSupport(event, state, "想退貨");
  await routes.acknowledgeHumanSupport(event, {}, "查訂單");
  assert.deepEqual(calls,{ claims:2, replies:1, logged:3 });
  assert.deepEqual(state.checkout, { step:"address" });
  console.log("PASS explicit after-sales requests route to human, deduplicate and leave active form untouched");
})().catch(error => { console.error(error); process.exitCode=1; });

const greetingStart = message.indexOf("  // Only clear requests for help");
assert.ok(greetingStart > message.indexOf("if (isAfterSalesSupportRequest(text))"));
const help = runInNewContext(
  source.slice(source.indexOf("function buttonAction("), source.indexOf("function mainQuick(")) +
  source.slice(source.indexOf("function choiceCard("), source.indexOf("const checkoutPaymentButtons")) +
  "\n(async function(event,state,text){" + message.slice(greetingStart) + ")",
  {
    flexCard: (title, description) => ({ type: "flex", contents: { title, description } }),
    reply: (_token, response) => response,
    acknowledgeHumanSupport: () => "human",
  },
);
(async () => {
  for (const input of ["你好", "在嗎？", "方便問一下嗎", "hello!"]) {
    const state = Object.freeze({});
    const card = await help({replyToken:"fixture"}, state, input);
    assert.equal(card.type, "flex");
    assert.equal(card.quickReply, undefined);
    assert.equal(card.contents.footer.layout, "vertical");
    assert.deepEqual(Array.from(card.contents.footer.contents, button =>
      [button.type, button.action.type, button.action.label, button.action.text]), [
      ["button", "message", "看商品", "看產品"],
      ["button", "message", "常見問題", "常見問題"],
      ["button", "message", "找客服", "人工客服"],
    ]);
    assert.match(card.altText, /看產品、常見問題、人工客服/);
  }
  assert.equal(await help({}, {}, "請問龜鹿膏吃了會怎樣？"), "human");
  assert.equal(await help({}, {}, "謝謝"), true);
  console.log("PASS help greetings show visible actions and text fallback only");
})().catch(error => { console.error(error); process.exitCode = 1; });
