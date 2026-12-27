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
const explicitSupport = message.indexOf("if (isAfterSalesSupportRequest(text)) {");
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


 // Execute the actual pre-form contact routing, against the same exact
 // owner alert pattern. No LINE SDK, network, or customer data is involved.
const ownerSource=fs.readFileSync(require("node:path").join(__dirname,"line-owner-alert-runtime.js"),"utf8");
const alertPatternSource=ownerSource.match(/const SUPPORT_PATTERN = (.+);/);
assert.ok(alertPatternSource);
assert.ok(message.includes("if ("+alertPatternSource[1]+".test(text)) text = \"人工客服\";"), "Human support command patterns must not diverge");
const alertPattern=runInNewContext(alertPatternSource[1]);
const topicPatternSource=ownerSource.match(/const SUPPORT_TOPIC_PATTERN = (.+);/);
assert.ok(topicPatternSource&&message.includes("const supportTopic = "+topicPatternSource[1]+".exec(text);"),"Category pattern must match manager alert");
const routeEnd=message.indexOf("  // Exact recipe shortcuts");
assert.ok(routeEnd>0);
const prefix=message.slice(0,routeEnd)+"\nreturn \"fall-through\";\n}";
const { aliasRoute, stateForTest } = runInNewContext(
  "(function(){ let state; const getState=()=>state; "+supportRoute+"\n"+prefix+"; return {aliasRoute:(event,nextState)=>{state=nextState;return handleMessage(event);}, stateForTest:()=>state};})()",
  {
    require: name=>{assert.equal(name,"./line-source-attribution");return {normalizeProductEntry:x=>x,normalizeBusinessEntry:x=>x};},
    sanitizeUserText: value=>String(value).trim(),
    serviceInquiryReply:()=>null,
    reply: async (_token,payload)=>payload,
    textMsg: text=>({type:"text",text}),
    flexCard: (title,body,buttons)=>({type:"flex",title,body,buttons}),
    choiceCard: (title,body,buttons)=>({type:"flex",title,body,buttons}),
    trialCheckoutHoldReply: checkout=>({type:"hold", orderId:checkout.orderId}),
    supportTopics: {record: async()=>{}},
    customerReceipts: {enabled:()=>false},
    mainQuick:()=>[]
  });

(async()=>{
  const inputs=["找客服","客服協助","聯絡客服","我要找客服","我要客服協助","我要聯絡客服","人工客服","我要人工客服","客服","官方客服留言"];
  for(const text of inputs){
    assert.equal(alertPattern.test(text),true);
    const event={message:{type:"text",text},source:{userId:"fixture"},replyToken:"fixture-token"};
    const checkout={step:"address"}, merchant={step:"name"};
    const state={checkout,businessInquiry:merchant,consumerCustomQuantityId:"fixture-item"};
    const card=await aliasRoute(event,state);
    assert.equal(card.title,"仙加味｜人工客服");
    assert.match(card.body,/直接在此對話留言/);
    assert.match(card.body,/我們將由專人接續回覆/);
    assert.deepEqual(Array.from(card.buttons, x=>x.text),["客服｜商品與用法","客服｜價格與優惠","客服｜訂單與配送","客服｜商家合作","繼續填寫"]);
    assert.equal(state.checkout,checkout);
    assert.equal(state.businessInquiry,merchant);
    assert.equal(state.consumerCustomQuantityId,undefined);
    const uncertain={checkout:{crmUncertain:true,trial:true,orderId:"SYNTHETIC"}};
    const note=await aliasRoute(event,uncertain);
    assert.match(note.text,/SYNTHETIC/);
    assert.match(note.text,/勿再次送出或重複付款/);
  }
  for(const topic of ["商品與用法","價格與優惠","訂單與配送","商家合作"]){
    const state={checkout:{step:"address"},businessInquiry:{step:"name"}};
    const before=JSON.stringify(state);
    const card=await aliasRoute({message:{type:"text",text:"客服｜"+topic},source:{userId:"fixture"}},state);
    assert.equal(card.title,"仙加味｜"+topic);
    assert.match(card.body,/請直接留言/);
    assert.equal(card.buttons[0].text,"繼續填寫");
    assert.equal(card.buttons[1].text,"客服分類");
    assert.equal(state.humanSupportPaused,true);
    assert.equal(await aliasRoute({message:{type:"text",text:"我想詢問這個產品"},source:{userId:"fixture"}},state),true);
    assert.equal(await aliasRoute({message:{type:"text",text:"繼續填寫"},source:{userId:"fixture"}},state),"fall-through");
    assert.equal(JSON.stringify(state),before);
  }
  const back=await aliasRoute({message:{type:"text",text:"客服分類"},source:{userId:"fixture"}},{});
  assert.equal(back.title,"仙加味｜人工客服");
  const generalContact=await aliasRoute({message:{type:"text",text:"聯絡我們"},source:{userId:"fixture"}},{});
  assert.equal(generalContact.title,"仙加味｜聯絡我們");
  assert.ok(generalContact.buttons.some(x=>x.text==="官方客服留言"));
  assert.equal(await aliasRoute({message:{type:"text",text:"找客服是怎麼回事？"},source:{userId:"fixture"}},{}),"fall-through");
  console.log("PASS all existing owner-alert aliases route before forms, preserve checkout and block uncertain trial resubmission");
})().catch(error=>{console.error(error);process.exitCode=1;});

(async()=>{
  const event = text => ({message:{type:"text", text},source:{userId:"fixture"},replyToken:"fixture",webhookEventId:"fixture"});
  for (const [key,resume] of [
    ["checkout","繼續填寫"],["merchantOrderInquiry","繼續商家採購"],
    ["businessInquiry","繼續合作洽談"],["merchantQuickOrder","商採清單"],
  ]) {
    for (const request of ["退款","查訂單","我的訂單還沒收到"]) {
      const draft={step:"address",data:{original:"fixture"}};
      const state={[key]:draft,cart:["unchanged"]};
      const result=await aliasRoute(event(request),state);
      assert.equal(result.title,"仙加味｜訂單與配送");
      assert.deepEqual(Array.from(result.buttons,x=>x.text),[resume,"客服分類"]);
      assert.equal(state.humanSupportPaused,true);
      assert.equal(await aliasRoute(event("補充內容，請幫我確認"),state),true);
      assert.equal(await aliasRoute(event("17"),state),true);
      assert.equal(state[key],draft);
      assert.equal(JSON.stringify(draft),JSON.stringify({step:"address",data:{original:"fixture"}}));
      assert.deepEqual(state.cart,["unchanged"]);
      assert.equal(await aliasRoute(event(resume),state),"fall-through");
      assert.equal(state.humanSupportPaused,undefined);
    }
  }
  const custom={consumerCustomQuantityId:"fixture", cart:["unchanged"]};
  assert.equal((await aliasRoute(event("退款"),custom)).type,"text");
  assert.equal(custom.consumerCustomQuantityId,undefined);
  assert.deepEqual(custom.cart,["unchanged"]);
  const held={checkout:{trial:true,crmUncertain:true,orderId:"FIXTURE"}};
  assert.equal((await aliasRoute(event("查訂單"),held)).type,"hold");
  assert.equal(held.humanSupportPaused,true);
  assert.equal(held.checkout.orderId,"FIXTURE");
  console.log("PASS after-sales suspends four active form types and preserves uncertain trial, cart and quantity safety");
})().catch(error=>{console.error(error);process.exitCode=1;});
