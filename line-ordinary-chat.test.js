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
const attributionSource=fs.readFileSync(require("node:path").join(__dirname,"line-source-attribution.js"),"utf8");
// Use the actual exact prefill definitions; avoid requiring middleware or SDK/network hooks.
const websiteEntryRoutes=runInNewContext(attributionSource.slice(attributionSource.indexOf("const EXPLICIT_ENTRY_PREFILLS"),attributionSource.indexOf("function cleanup"))+
  "\n({normalizeProductEntry,normalizeBusinessEntry,isCheckoutWebsitePrefill})");
const supportRoute = source.slice(source.indexOf("function isAfterSalesSupportRequest("), source.indexOf("async function handleMessage(event)"));
const calls = { claims: 0, replies: 0, logged: 0 };
const routes = runInNewContext(supportRoute + "\n({ isAfterSalesSupportRequest, acknowledgeHumanSupport })", {
  supportTopics: { record: async () => { calls.logged++; } },
  customerReceipts: { enabled: () => true, claim: async () => { calls.claims++; return calls.claims === 1; } },
  reply: async () => { calls.replies++; return true; },
  textMsg: text => ({type:"text", text}),
});
const naturalAfterSales=["我的訂單怎麼還沒收到？","請問我的訂單出貨了嗎？","可以幫我查一下訂單嗎？","您好，想請問這筆訂單寄出了嗎","請問我要怎麼退貨？","我想取消這筆訂單","我已經匯款了，但還沒收到商品","請問一下原本的訂單目前怎麼出貨","查詢我的訂單","麻煩幫我查出貨進度","我的訂單尚未收到貨","這張訂單什麼時候到貨呢？"];
const ordinaryFields=["取消","查看購買清單","這個能退款嗎","我想買龜鹿膏","訂購與試喝","你好","台北市測試路1號","測試商家 要貨20盒","商品的配送費用是多少","我要買試喝組","已經匯款","這筆訂單要5罐","訂單地址是台北市測試路1號"];
for (const input of ["退款", "我要退款", "想退貨", "請協助換貨。", "查訂單", "我的訂單還沒收到", "查出貨進度", ...naturalAfterSales]) assert.equal(routes.isAfterSalesSupportRequest(input), true, input);
for (const input of ordinaryFields) assert.equal(routes.isAfterSalesSupportRequest(input), false, input);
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
  source.slice(source.indexOf("function isShortServiceHint("),source.indexOf("function clearProductContext(")) +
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
      ["button", "message", "搜尋商品與問答", "搜尋商品與問答"],
      ["button", "message", "找客服", "人工客服"],
    ]);
    assert.match(card.altText, /看產品、常見問題、搜尋商品與問答、人工客服/);
  }
  assert.equal(await help({}, {}, "請問龜鹿膏吃了會怎樣？"), "human");
  assert.equal(await help({}, {}, "謝謝"), true);
  assert.equal((await help({}, {}, "問一下")).contents.footer.contents.length,6);
  assert.equal((await help({}, {}, "可以嗎？")).contents.footer.contents.length,6);
  assert.equal(await help({}, {checkout:{}}, "問一下"),true);
  assert.equal(await help({}, {}, "哈"),true);
  console.log("PASS help greetings show visible actions and text fallback only");
})().catch(error => { console.error(error); process.exitCode = 1; });


 // Execute the actual pre-form contact routing, against the same exact
 // owner alert pattern. No LINE SDK, network, or customer data is involved.
const ownerSource=fs.readFileSync(require("node:path").join(__dirname,"line-owner-alert-runtime.js"),"utf8");
const alertPatternSource=ownerSource.match(/const SUPPORT_PATTERN = (.+);/);
assert.ok(alertPatternSource);
assert.ok(message.includes("if ("+alertPatternSource[1]+".test(text)) text = \"人工客服\";"), "Human support command patterns must not diverge");
const alertPattern=runInNewContext(alertPatternSource[1]);
const mixedHumanGuard=runInNewContext(ownerSource.slice(ownerSource.indexOf("function isMixedHumanSupportRequest("),ownerSource.indexOf("// LINE may redeliver"))+"\nisMixedHumanSupportRequest");
const topicPatternSource=ownerSource.match(/const SUPPORT_TOPIC_PATTERN = (.+);/);
assert.ok(topicPatternSource&&message.includes("const supportTopic = "+topicPatternSource[1]+".exec(text);"),"Category pattern must match manager alert");
const routeEnd=message.indexOf("  // Exact recipe shortcuts");
assert.ok(routeEnd>0);
const prefix=message.slice(0,routeEnd)+"\nreturn \"fall-through\";\n}";
const { aliasRoute, stateForTest } = runInNewContext(
  "(function(){ let state; const getState=()=>state; "+supportRoute+"\n"+prefix+"; return {aliasRoute:(event,nextState)=>{state=nextState;return handleMessage(event);}, stateForTest:()=>state};})()",
  {
    require: name=>{assert.equal(name,"./line-source-attribution");return websiteEntryRoutes;},
    sanitizeUserText: value=>String(value).trim(),
    ...require("./medical-referral-policy"),
    serviceInquiryReply:()=>null,
    ownerAlert:{isMixedHumanSupportRequest:mixedHumanGuard},
    reply: async (_token,payload)=>payload,
    textMsg: text=>({type:"text",text}),
    flexCard: (title,body,buttons)=>({type:"flex",title,body,buttons}),
    choiceCard: (title,body,buttons)=>({type:"flex",title,body,buttons}),
    trialCheckoutHold: state=>state.checkout?.trial&&(state.checkout.sending||state.checkout.crmUncertain)?state.checkout:null,
    trialCheckoutHoldReply: checkout=>({type:"hold", orderId:checkout.orderId}),
    getProduct: id=>{const p=require("./line-sales-master.json").products[id];return p?{...p,id}:null;},
    productBubble:p=>({type:"product",id:p.id}),
    orderNoticeForProduct:p=>p.fulfillmentNotice,
    productMenuReply:()=>({type:"products"}),
    trialCampaignReply:()=>({type:"trial-menu"}),
    usageReply:p=>({type:"usage",id:p.id}),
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
    for (const request of ["退款","查訂單","我的訂單還沒收到",...naturalAfterSales]) {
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
  for(const request of naturalAfterSales) {
    const customDraft={consumerCustomQuantityId:"fixture",cart:["unchanged"]};
    assert.equal((await aliasRoute(event(request),customDraft)).type,"text");
    assert.equal(customDraft.consumerCustomQuantityId,undefined,"after-sales must exit custom quantity");
    assert.deepEqual(customDraft.cart,["unchanged"]);
    const trialHold={checkout:{trial:true,crmUncertain:true,orderId:"FIXTURE"}};
    assert.equal((await aliasRoute(event(request),trialHold)).type,"hold");
    assert.equal(trialHold.humanSupportPaused,true);
    assert.equal(trialHold.checkout.orderId,"FIXTURE");
  }
  for(const text of ["台北市測試路1號","測試商家 要貨20盒","已經匯款","這筆訂單要5罐"]) {
    assert.equal(await aliasRoute(event(text),{checkout:{step:"address"}}),"fall-through","normal field remains available");
  }
  console.log("PASS after-sales suspends four active form types and preserves uncertain trial, cart and quantity safety");
})().catch(error=>{console.error(error);process.exitCode=1;});

// Execute actual bounded product-context helpers using approved catalog
// fixtures, and actual follow-up routing block with a stub reply (no LINE API).
const fixtureProducts=Object.entries(require("./line-sales-master.json").products).map(([id,p])=>({...p,id}));
const fixtureContext={
 DATA:{products:fixtureProducts},getProduct:id=>fixtureProducts.find(p=>p.id===id),
 detectProduct:text=>fixtureProducts.find(p=>
   (p.id==="guilu-gao"&&/龜鹿膏/.test(text)) ||
   (p.id==="luerong-fen"&&/鹿茸粉/.test(text)) ||
   (p.id==="guilu-drink-30"&&/30cc/i.test(text)) ||
   (p.id==="guilu-drink-180"&&/180cc/i.test(text))),
 productBubble: p=>({type:"product",id:p.id}),usageReply:p=>({type:"usage",id:p.id}),
 qtyMenu:p=>({type:"quantity-menu",id:p.id}),trialCampaignReply:()=>({type:"trial-menu"}),
 websiteUsageReply:q=>({text:q,items:[]}),websiteUsageCard:r=>({type:"recipe",result:r}),
 choiceCard:(title,body,buttons)=>({type:"choice",title,body,buttons}),absoluteUrl:path=>path,
 orderNoticeForProduct:p=>p.fulfillmentNotice,reply:(_token,payload)=>payload,
 productMenuReply:()=>({type:"products"}),Date
};
const helperSource=source.slice(source.indexOf("function shortProductFollowup("),source.indexOf("async function handleMessage(event)"));
const actualContextRoutes=runInNewContext(helperSource+"\n({shortProductFollowup,clearProductContext,rememberProductContext,rememberExplicitProduct,explicitProductQuestion,mixedOrUnspecifiedProduct,productFollowupCard})",fixtureContext);
const {shortProductFollowup,rememberProductContext,rememberExplicitProduct,clearProductContext,explicitProductQuestion,productFollowupCard,mixedOrUnspecifiedProduct}=actualContextRoutes;
for(const [q,intent] of [["多少錢","price"],["錢","price"],["吃","use"],["喝","use"],["煮","recipe"],["買","buy"],["寄","delivery"],["保存","storage"],["成份","ingredients"],["多少","amount"],["吃多少","use"],["那怎麼吃呢？","use"],["那個的使用方式","use"],["這個的食用方式","use"],["怎麼煮","recipe"],["它的成分是什麼","ingredients"],["開封後如何保存","storage"],["幾天出貨","shipping"],["這款怎麼買","buy"],["那可以試喝嗎","trial"]]) assert.equal(shortProductFollowup(q),intent,q);
for(const q of ["價格方案","這款吃了能改善關節嗎","可以保存多久","開封後冰了兩天還能喝嗎","我要退款","幫我推薦","地址","開始結帳","申請試喝","使用方式","看產品","需要退款多少錢","兩罐多少錢"]) assert.equal(shortProductFollowup(q),null,q);
const state={cart:["unchanged"]};
rememberProductContext(state,fixtureContext.getProduct("guilu-gao"));
assert.equal(state.lastProductId,"guilu-gao");
assert.equal(productFollowupCard("use",fixtureContext.getProduct(state.lastProductId)).id,"guilu-gao");
assert.match(productFollowupCard("ingredients",fixtureContext.getProduct(state.lastProductId)).body,/鹿角萃取物/);
assert.match(productFollowupCard("storage",fixtureContext.getProduct(state.lastProductId)).body,/開封後密封冷藏/);
assert.equal(productFollowupCard("recipe",fixtureContext.getProduct(state.lastProductId)).type,"recipe");
assert.equal(productFollowupCard("buy",fixtureContext.getProduct(state.lastProductId)).type,"quantity-menu");
assert.equal(productFollowupCard("trial",fixtureContext.getProduct(state.lastProductId)).type,"trial-menu");
clearProductContext(state);
assert.equal(state.lastProductId,undefined);assert.deepEqual(state.cart,["unchanged"]);
rememberExplicitProduct(state,"180cc怎麼喝");
assert.equal(state.lastProductId,"guilu-drink-180");
assert.match(productFollowupCard("shipping",fixtureContext.getProduct(state.lastProductId)).body,/5～7/);
assert.doesNotMatch(productFollowupCard("shipping",fixtureContext.getProduct("guilu-gao")).body,/5～7/);
assert.equal(explicitProductQuestion("請問 龜鹿高怎麼煮？").product.id,"guilu-gao");
assert.equal(explicitProductQuestion("龜鹿飲180毫升怎麼保存").product.id,"guilu-drink-180");
const naturalExplicitQuestions=[
  ["請問一下 １８０ｍｌ，怎麼保存？","guilu-drink-180","storage"],
  ["想問 龜鹿飲 30 ml 玻璃罐的成份是什麼？","guilu-drink-30","ingredients"],
  ["龜鹿膏，怎麼吃？","guilu-gao","use"],
  ["想請問 鹿容粉：多少錢？","luerong-fen","price"],
  ["鋁袋怎麼買？","guilu-drink-180","buy"],
  ["玻璃罐的保存方式","guilu-drink-30","storage"],
  ["龜鹿飲180毫升怎麼保存","guilu-drink-180","storage"],
];
for(const [question,id,intent] of naturalExplicitQuestions){
  const parsed=explicitProductQuestion(question);
  assert.equal(parsed?.product.id,id,question);
  assert.equal(parsed?.intent,intent,question);
}
for(const question of ["130ml怎麼喝","180ml玻璃罐怎麼保存","龜鹿飲30ml鋁袋多少錢",
  "龜鹿膏和鹿茸粉怎麼煮","龜鹿膏懷孕可以吃嗎","龜鹿膏過期怎麼吃","180ml過期可以喝嗎"])
  assert.equal(explicitProductQuestion(question),null,question);

for(const q of ["龜鹿飲","龜鹿膏跟鹿茸粉怎麼喝","龜鹿膏跟龜鹿飲","龜鹿膏和四珍寶","30cc和180cc"])assert.equal(mixedOrUnspecifiedProduct(q),true,q);
for(const q of ["龜鹿膏今天不舒服怎麼吃","龜鹿膏過期還可以吃","龜鹿飲怎麼喝","龜鹿膏跟鹿茸粉怎麼喝","四珍寶怎麼吃"])assert.equal(explicitProductQuestion(q),null,q);
const contextualBlock=message.slice(message.indexOf("  // Resolve a short contextual question"), message.indexOf('  if (/^(價格方案'));
const contextual=runInNewContext(helperSource+"\n(async (event,state,text)=>{const followup=shortProductFollowup(text);"+contextualBlock+"\nreturn null;})",fixtureContext);
const explicitAnchor=message.indexOf("    if(explicitQuestion){");
const explicitEnd=message.indexOf("  const siteUsage = websiteUsageReply(text);");
assert.ok(explicitAnchor>0 && explicitEnd>explicitAnchor);
const explicitStart=message.lastIndexOf("  if (!state.checkout",explicitAnchor);
const direct=runInNewContext(helperSource+"\n(async (event,state,text)=>{const explicitQuestion=explicitProductQuestion(text);"+message.slice(explicitStart,explicitEnd)+"\nreturn null;})",fixtureContext);
(async()=>{
  const event={replyToken:"offline"};
  for(const [q,id] of naturalExplicitQuestions){
    const state={cart:["unchanged"],lastProductId:id==="guilu-gao"?"guilu-drink-180":"guilu-gao"};
    const card=await direct(event,state,q);
    assert.ok(card,q);
    assert.equal(state.lastProductId,id,q);
    assert.equal((await contextual(event,state,"多少錢")).contents.id,id,q);
    assert.deepEqual(state.cart,["unchanged"]);
    assert.equal(await direct(event,{checkout:{step:"address"}},q),null,q);
  }
  console.log("PASS natural explicit product questions preserve correct selection across the next short follow-up");
})().catch(error=>{console.error(error);process.exitCode=1;});

(async()=>{
 const event={replyToken:"fixture"};const current={cart:[],lastProductId:"guilu-gao",lastProductAt:Date.now()};
 assert.equal((await contextual(event,current,"多少錢")).contents.id,"guilu-gao");
 assert.equal((await contextual(event,current,"怎麼吃")).id,"guilu-gao");
 assert.equal((await contextual(event,current,"怎麼買")).type,"quantity-menu");
 assert.equal((await contextual(event,current,"吃")).id,"guilu-gao");
 const amount=await contextual(event,current,"多少");
 assert.match(amount.title,/您想問哪一種/);
 assert.deepEqual(Array.from(amount.buttons,b=>b.text),["商品問答｜guilu-gao｜price","商品問答｜guilu-gao｜use","找客服"]);
 assert.equal((await contextual(event,{},"多少")).title,"您想問哪一種？");
 const delivery=await contextual(event,current,"寄");
 assert.deepEqual(Array.from(delivery.buttons,b=>b.text),["配送付款","商品問答｜guilu-gao｜shipping","找客服"]);
 assert.deepEqual(Array.from((await contextual(event,{},"多少")).buttons,b=>b.text),["價格","怎麼吃","找客服"]);
 assert.deepEqual(Array.from((await contextual(event,{},"寄")).buttons,b=>b.text),["配送付款","多久出貨","找客服"]);
 const chooser=await contextual(event,{},"成份");
 assert.ok(chooser.buttons.some(b=>b.text==="商品問答｜guilu-gao｜ingredients"));
 assert.equal((await contextual(event,{},"買")).type,"products");
 const expired={...current,lastProductAt:Date.now()-31*60*1000};
 assert.equal((await contextual(event,expired,"怎麼吃")).title,"您想了解哪款商品？");
 assert.equal(await contextual(event,expired,"多少錢"),null); // existing all-price card path
 for(const name of ["checkout","businessInquiry","merchantOrderInquiry","merchantQuickOrder","consumerCustomQuantityId"]) {
   assert.equal(await contextual(event,{...current,[name]:{fixture:true}},"怎麼吃"),null,name);
 }
 assert.equal((await contextual(event,{},"可以試喝嗎")).type,"trial-menu");
 assert.equal((await contextual(event,{},"怎麼買")).type,"products");
 assert.deepEqual(current.cart,[]);
 assert.ok(message.indexOf("if (isSensitiveHealthQuestion(text))")<message.indexOf(contextualBlock));
 assert.ok(message.indexOf("if (state.checkout) return continueCheckout")<message.indexOf(contextualBlock));
 assert.match(message,/productDetailMatch[\s\S]{0,450}rememberProductContext/);
 assert.match(message,/usageMatch[\s\S]{0,450}rememberProductContext/);
 assert.match(message,/if \(approvedFaq\)[\s\S]{0,100}rememberExplicitProduct/);
 assert.match(message,/if \(text === "訂購與試喝"\) return reply\(event.replyToken, purchaseServiceReply\(state\)\)/);
 assert.match(message,/if \(\/\^\(申請試喝\|我要試喝\|試喝\|試喝組\|龜鹿飲試喝\)\$\/.test\(text\)\) \{\s*return reply\(event.replyToken, trialCampaignReply\(\)\)/);
 console.log("PASS bounded context: own products, short follow-ups, ambiguity, expired session, trial/ordering menus and active-form protection");
})().catch(e=>{console.error(e);process.exitCode=1});

(async()=>{
  const ask=(text,state)=>aliasRoute({message:{type:"text",text},source:{userId:"fixture"},replyToken:"fixture"},state);
  for(const [key,draft] of [["checkout",{step:"name"}],["checkout",{step:"address"}],["businessInquiry",{step:"details"}],["merchantOrderInquiry",{step:"delivery"}],["merchantQuickOrder",{items:[]}],["consumerCustomQuantityId","guilu-gao"]]) {
    const state={cart:[],[key]:draft};
    const before=JSON.stringify(state);
    for(const input of ["吃","多少","問一下","龜鹿膏多少錢","請問一下 龜鹿高、的成份？","請問一下 １８０ｍｌ，怎麼保存？","商品問答｜guilu-gao｜ingredients","搜尋商品與問答","搜尋 龜鹿","鹿茸","搜尋180ml","搜尋130cc","搜尋60ml","搜尋龜鹿飲180ml"]) {
      const card=await ask(input,state);
      assert.equal(card.title,"目前仍在填寫資料",key+input);
      assert.ok(card.buttons.some(b=>b.text==="找客服"));
      assert.equal(JSON.stringify(state),before);
    }
  }
  const emergencyState={checkout:{step:"address"}};
  const urgent=await ask("搜尋 胸痛",emergencyState);assert.match(urgent.text,/119/);assert.equal(emergencyState.checkout.step,"address");
  const held={checkout:{trial:true,crmUncertain:true,orderId:"fixture"}};
  assert.equal((await ask("多少",held)).type,"hold");
  assert.match((await ask("買",{checkout:{sending:true}})).text,/請勿重複送出/);
  const state={};
  assert.equal((await ask("商品問答｜guilu-gao｜use",state)).id,"guilu-gao");
  assert.equal(state.lastProductId,"guilu-gao");
  assert.equal((await ask("商品問答｜not-real｜use",{})).type,"products");
  // Old persistent buttons must keep the product written on their card, even
  // after another product was selected or its conversational context expired.
  for(const p of fixtureProducts){
    const other=fixtureProducts.find(x=>x.id!==p.id);
    const selected={lastProductId:p.id,lastProductAt:Date.now(),cart:["unchanged"]};
    const amount=await contextual({replyToken:"fixture"},selected,"多少");
    const delivery=await contextual({replyToken:"fixture"},selected,"寄");
    for(const [button,intent] of [[amount.buttons[0],"price"],[amount.buttons[1],"use"],[delivery.buttons[1],"shipping"]]){
      assert.equal(button.text,"商品問答｜"+p.id+"｜"+intent);
      for(const time of [Date.now(),Date.now()-31*60*1000]){
        const switched={cart:["unchanged"],lastProductId:other.id,lastProductAt:time};
        const result=await ask(button.text,switched);
        assert.equal(switched.lastProductId,p.id);
        if(intent==="price") assert.equal(result.contents.id,p.id);
        if(intent==="use") assert.equal(result.id,p.id);
        if(intent==="shipping"){
          assert.match(result.title,new RegExp(p.displayName));
          assert.equal(result.body,p.fulfillmentNotice||"目前詳細資訊請以商品包裝或客服確認為準。");
        }
        assert.deepEqual(switched.cart,["unchanged"]);
      }
      const checkout={cart:["unchanged"],checkout:{step:"address"}};
      const before=JSON.stringify(checkout);
      assert.equal((await ask(button.text,checkout)).title,"目前仍在填寫資料");
      assert.equal(JSON.stringify(checkout),before);
    }
  }
  console.log("PASS short hints and stale question buttons preserve all six active form types");
})().catch(error=>{console.error(error);process.exitCode=1});

const searchOnly=source.slice(source.indexOf("function customerSearchRequest("),source.indexOf("async function handleMessage(event)"));
const searchCards=runInNewContext(
  source.slice(source.indexOf("function buttonAction("),source.indexOf("function mainQuick(")) +
  source.slice(source.indexOf("function flexCard("),source.indexOf("const checkoutPaymentButtons")) +
  searchOnly+"\n({customerSearchRequest,customerSearchReply})",{
    DATA:require("./data.json"),
    publicCatalog:{current:()=>require("./line-partner-public-carousel.json").products}
  });
function searchActions(text){
  const request=searchCards.customerSearchRequest(text);
  assert.ok(request,text);
  const card=searchCards.customerSearchReply(request);
  assert.equal(card.type,"flex");
  assert.ok(card.contents.footer.contents.length<=9);
  assert.ok(card.contents.footer.contents.every(b=>b.type==="button"&&b.action.type==="message"&&b.action.label.length<=20));
  assert.ok(card.contents.footer.contents.some(b=>b.action.text==="找客服"));
  const originalActions=Array.from(card.contents.footer.contents,b=>b.action.text);
  // Exercise the actual outbound visual and button guards: a search suggestion
  // containing the word 試喝 only on its button must not become the trial form.
  const before=card.contents.body.contents[1].text;
  require("./line-recording-ui-fix").applyBubbleFix(card.contents);
  require("./line-card-compact-guard").compactBubble(card.contents);
  require("./line-product-card-action-guard").normalizeActions(card.contents);
  assert.equal(card.contents.body.contents[1].text,before);
  assert.deepEqual(Array.from(card.contents.footer.contents,b=>b.action.text),originalActions);
  assert.ok(!card.contents.xjwTrialMedia);
  return {card,actions:originalActions};
}
assert.ok(searchActions("搜尋商品與問答").actions.includes("訂購與試喝"));
assert.ok(searchActions("搜尋 保存").actions.includes("保存"));
assert.ok(searchActions("搜尋 試喝").actions.includes("訂購與試喝"));
assert.ok(searchActions("搜尋 ３０ｃｃ").actions.includes("產品詳情｜guilu-drink-30"));
assert.ok(searchActions("搜尋 180cc").actions.includes("產品詳情｜guilu-drink-180"));
assert.ok(searchActions("龜鹿").actions.includes("產品詳情｜guilu-gao"));
assert.ok(searchActions("搜尋 四珍寶").actions.includes("詢問商品｜uboss-sizhenbao"));
assert.ok(searchActions("搜尋龜鹿高").actions.includes("產品詳情｜guilu-gao"));
assert.ok(searchActions("搜尋 退款").actions.includes("客服｜訂單與配送"));
const miss=searchActions("搜尋 未知字串");
assert.match(miss.card.altText,/暫無相符項目/);
assert.doesNotMatch(JSON.stringify(miss.card),/未知字串/);
for(const text of ["龜鹿膏","開始結帳","取消","我要退款","123","我的訂單"])assert.equal(searchCards.customerSearchRequest(text),null);
assert.ok(message.indexOf("if (isSensitiveHealthQuestion(text))")<message.indexOf("if (searchRequest) return reply(event.replyToken,customerSearchReply(searchRequest))"));
console.log("PASS searchable products, FAQ topic cards, no-match fallback and safety order; no external services");

const capacitySearchCases=[
  ["搜尋180ml",["產品詳情｜guilu-drink-180"]],
  ["搜尋１８０ ｍＬ",["產品詳情｜guilu-drink-180"]],
  ["搜尋30毫升",["產品詳情｜guilu-drink-30"]],
  ["搜尋130ml",[]],["搜尋130cc",[]],
  ["搜尋龜鹿飲180ml",["產品詳情｜guilu-drink-180"]],
  ["搜尋30ml玻璃罐",["產品詳情｜guilu-drink-30"]],
  ["搜尋60ml",["詢問商品｜jinan-sisheng-siwuyin","詢問商品｜guilu-vitality"]],
  ["搜尋30.0ml",["產品詳情｜guilu-drink-30"]],
  ["搜尋30ml鋁袋",[]],["搜尋龜鹿飲30ml鋁袋",[]],
  ["搜尋龜鹿飲60ml",[]],["搜尋60ml龜鹿活力飲",["詢問商品｜guilu-vitality"]],
  ["搜尋180ml保存",["產品詳情｜guilu-drink-180"]],
  ["搜尋180",[]],["搜尋30cc／180cc",[]]
];
const productActions=actions=>actions.filter(action=>/^(產品詳情|詢問商品)｜/.test(action));
for(const [query,expected] of capacitySearchCases)assert.deepEqual(productActions(searchActions(query).actions),expected,query);
assert.match(searchActions("搜尋130cc").card.altText,/暫無相符項目/);
assert.match(searchActions("搜尋180").card.altText,/請確認搜尋規格/);
assert.match(searchActions("搜尋30cc／180cc").card.altText,/請確認搜尋規格/);
assert.ok(searchActions("搜尋180ml保存").actions.includes("保存"));
assert.deepEqual(productActions(searchActions("搜尋枸杞").actions),["產品詳情｜guilu-gao","產品詳情｜guilu-drink-30","產品詳情｜guilu-drink-180"]);
console.log("PASS exact capacity unit aliases, boundaries, authoritative partner sizes, container constraints and topic/ingredient compatibility");


(async()=>{
  // Execute the actual handler through the search branch with synthetic data;
  // no SDK client, network, account credentials, or state persistence.
  const searchEnd=message.indexOf("  if (text === \"移除舊組合\" && hasUnavailableCombo(state.cart))");
  assert.ok(searchEnd>0);
  const handler=runInNewContext(
    source.slice(source.indexOf("function buttonAction("),source.indexOf("function mainQuick("))+
    source.slice(source.indexOf("function flexCard("),source.indexOf("const checkoutPaymentButtons"))+
    supportRoute+message.slice(0,searchEnd)+"\nreturn null;\n}"+
    "\nhandleMessage",{
      require:name=>{assert.equal(name,"./line-source-attribution");return websiteEntryRoutes;},
      sanitizeUserText:x=>String(x).trim(),serviceInquiryReply:()=>null,
      getState:()=>({cart:[]}),reply:(_token,payload)=>payload,process:{env:{}},
      DATA:require("./data.json"),publicCatalog:{current:()=>require("./line-partner-public-carousel.json").products},
      getProduct:id=>require("./data.json").products.find(p=>p.id===id),productBubble:p=>({type:"fixture-product",id:p.id}),
      ...require("./medical-referral-policy"),
      ownerAlert:{pushOwnerAlert:async()=>true,isMixedHumanSupportRequest:mixedHumanGuard},
      healthQuestionIntakeReply:()=>({type:"fixture-health"}),
      textMsg:(text,buttons)=>({type:"text",text,buttons})
    });
  const event=text=>({message:{type:"text",text},source:{userId:"synthetic-only"},replyToken:"offline"});
  for(const [text,expected] of [["搜尋商品與問答","常見問題"],["搜尋 30cc","產品詳情｜guilu-drink-30"],["搜尋 保存","保存"],["龜鹿","產品詳情｜guilu-gao"]]){
    const card=await handler(event(text));
    assert.equal(card.type,"flex");
    assert.ok(card.contents.footer.contents.some(b=>b.action.text===expected));
  }

  for(const [query,expected] of capacitySearchCases){
    const card=await handler(event(query));
    assert.equal(card.type,"flex",query);
    const actual=Array.from(card.contents.footer.contents,b=>b.action.text);
    assert.deepEqual(productActions(actual),expected,query);
  }
  // The same precise specification behavior must apply to ordinary customer
  // conversation, not only the explicit search command.
  const invalidDirect=["130cc","130ml","８０ｍｌ","龜鹿飲80cc","180cc玻璃罐","30cc鋁袋","請問 龜鹿飲130ml的價格？","龜鹿飲３０ｍｌ鋁袋保存"];
  for(const input of invalidDirect){
    const card=await handler(event(input));
    assert.match(card.altText,/暫無相符項目/,input);
    const actions=Array.from(card.contents.footer.contents,b=>b.action.text);
    assert.deepEqual(productActions(actions),[],input);
    assert.ok(actions.includes("找客服"),input);
  }
  const partnerCapacity=await handler(event("60ml"));
  assert.deepEqual(productActions(Array.from(partnerCapacity.contents.footer.contents,b=>b.action.text)),["詢問商品｜jinan-sisheng-siwuyin","詢問商品｜guilu-vitality"]);
  for(const [input,id] of [["30cc","guilu-drink-30"],["30毫升玻璃罐","guilu-drink-30"],["180ml","guilu-drink-180"],["龜鹿飲１８０ｍＬ鋁袋","guilu-drink-180"],["30.0ml","guilu-drink-30"]]){
    assert.equal((await handler(event(input))).contents.id,id,input);
  }
  console.log("PASS ordinary direct capacity requests: eight rejected specifications, partner matches and five correct direct SKU selections");
  const adverseCapacity=await handler(event("搜尋180ml喝完頭暈"));
  assert.match(adverseCapacity.text,/停止食用/);
  const qualityCapacity=await handler(event("搜尋180ml發霉"));
  assert.match(qualityCapacity.text,/不要食用/);
  console.log("PASS actual handler exact capacity search retains adverse/food quality priority");
  const urgent=await handler(event("搜尋 胸痛"));
  assert.equal(urgent.type,"text");
  assert.match(urgent.text,/119/);
  assert.equal((await handler(event("搜尋 孕婦能否食用"))).type,"fixture-health");
  console.log("PASS actual customer message handler search routing plus medical priority");
})().catch(e=>{console.error(e);process.exitCode=1});

(async()=>{
  const ask=(text,state)=>aliasRoute({message:{type:"text",text},source:{userId:"synthetic"},replyToken:"fixture"},state);
  const cases=[
    ["想煮湯也能試喝嗎",["怎麼煮","申請試喝","找客服"]],
    ["龜鹿飲180ml怎麼保存和怎麼買",["商品問答｜guilu-drink-180｜storage","商品問答｜guilu-drink-180｜buy","找客服"]],
    ["請問一下 １８０ｍｌ，怎麼保存、怎麼買？",["商品問答｜guilu-drink-180｜storage","商品問答｜guilu-drink-180｜buy","找客服"]],
    ["運費多少",["配送付款","申請試喝","找客服"]]
  ];
  for(const [q,expected] of cases){
    const state={cart:[]};
    const card=await ask(q,state);
    assert.deepEqual(Array.from(card.buttons,b=>b.text),expected,q);
    assert.deepEqual(state.cart,[]);
    if(q.includes("保存")){assert.equal(state.lastProductId,"guilu-drink-180");assert.match(card.body,/未開封置於陰涼乾燥處/);assert.match(card.body,/開封後請儘速飲用完畢/);}
  }
  assert.equal((await ask("試喝運費多少",{})).type,"trial-menu");
  for(const [key,draft] of [["checkout",{step:"name"}],["checkout",{step:"address"}],["businessInquiry",{step:"details"}],["merchantOrderInquiry",{step:"delivery"}],["merchantQuickOrder",{items:[]}],["consumerCustomQuantityId","guilu-gao"]]) {
    for(const input of [...cases.map(v=>v[0]),"試喝運費多少"]){
      const state={cart:[],[key]:draft};
      const before=JSON.stringify(state);
      const card=await ask(input,state);
      assert.equal(card.title,"目前仍在填寫資料",key+input);
      assert.equal(JSON.stringify(state),before);
    }
  }
  for(const q of ["龜鹿膏懷孕可以吃嗎和怎麼買","胸痛可以試喝嗎","龜鹿膏和鹿茸粉怎麼買","我不要試喝","查訂單","我要退款","請問地址在哪"]){
    const state={cart:[]};
    const reply=await ask(q,state);
    assert.ok(!reply?.title || !/料理搭配與試喝|您想了解的內容|請選擇想了解的運費/.test(reply.title),q);
  }
  console.log("PASS compound customer questions preserve both choices, distinct freight and 30 protected form scenarios");
})().catch(e=>{console.error(e);process.exitCode=1;});

(async()=>{
  const ask=(text,state)=>aliasRoute({message:{type:"text",text},source:{userId:"synthetic"},replyToken:"fixture"},state);
  const cases=[
    ["試喝後頭暈",/停止食用.*儘速/],
    ["龜鹿膏胸悶",/立即撥打 119/],
    ["龜鹿飲喝完呼吸不順",/立即撥打 119/],
    ["龜鹿膏發霉",/不要食用/],
    ["龜鹿飲怎麼保存吃完後暈眩",/停止食用.*儘速/],
    ["沒有胸悶，但是呼吸不順",/立即撥打 119/],
    ["沒有發霉但酸臭",/不要食用/],
    ["龜鹿膏食用後嘔吐，還能買嗎",/停止食用.*儘速/],
    ["龜鹿飲包裝破損",/不要食用/],
    ["試喝後喉嚨腫",/立即撥打 119/],
    ["試喝後嘴唇腫",/停止食用.*儘速/]
  ];
  const states=[["none",null],["checkout",{step:"name",data:{original:"fixture"}}],["checkout",{step:"address"}],["businessInquiry",{step:"details"}],["merchantOrderInquiry",{step:"delivery"}],["merchantQuickOrder",{items:[]}],["consumerCustomQuantityId","guilu-gao"]];
  for(const [key,draft] of states)for(const [input,expected] of cases){
    const state={cart:[],...(key==="none"?{}:{[key]:draft})};
    const before=JSON.stringify(draft);
    const card=await ask(input,state);
    assert.match(card.text,expected,key+input);
    assert.doesNotMatch(JSON.stringify(card),/申請試喝|重新購買|查看商品資訊|確認退款|查看價格/);
    assert.equal(JSON.stringify(draft),before,key+input);
    assert.deepEqual(state.cart,[]);
    if(key!=="none"&&key!=="consumerCustomQuantityId")assert.equal(state.humanSupportPaused,true);
  }
  for(const input of ["沒有胸悶，想問保存","沒頭暈，只想問價格","沒有發霉","龜鹿膏怎麼保存才不會發霉","龜鹿膏怎麼保存","運費多少"]){
    const result=await ask(input,{cart:[]});
    assert.doesNotMatch(JSON.stringify(result),/立即撥打 119|先停止食用|先不要食用/,input);
  }
  console.log("PASS acute, adverse and food quality actual prefix: 77 isolated cases, six active form states untouched and safety-first replies");
})().catch(e=>{console.error(e);process.exitCode=1;});

(async()=>{
  const ask=(text,state)=>aliasRoute({message:{type:"text",text},source:{userId:"synthetic"},replyToken:"fixture"},state);
  const state={cart:[],consumerCustomQuantityId:"guilu-gao"};
  assert.match((await ask("龜鹿膏食用後頭暈",state)).text,/停止食用/);
  assert.equal(state.safetyQuantityPaused,true);
  const hold=await ask("3",state);
  assert.equal(hold.title,"數量填寫暫停");
  assert.equal(state.consumerCustomQuantityId,"guilu-gao");
  assert.deepEqual(state.cart,[]);
  assert.equal(await ask("選擇數量｜guilu-gao",state),"fall-through");
  assert.equal(state.safetyQuantityPaused,undefined);
  assert.equal(state.consumerCustomQuantityId,undefined);
  assert.deepEqual(state.cart,[]);
  console.log("PASS adverse interruption blocks subsequent bare quantity; only explicit menu selection resumes");
})().catch(e=>{console.error(e);process.exitCode=1;});

(async()=>{
  const ask=(text,state)=>aliasRoute({message:{type:"text",text},source:{userId:"synthetic"},replyToken:"offline"},state);
  const home="我從仙加味官網進來，想詢問產品、試喝、購買或合作。";
  const faq="我看了常見問題，還有問題想詢問。";
  const directTrial="我從仙加味官網試喝頁進來，想申請龜鹿飲30cc試喝組。";
  const referral="我是經親友介紹認識仙加味，想申請龜鹿飲30cc試喝組。";
  const product="我從仙加味官網龜鹿膏商品頁進來，我想了解龜鹿膏100g的使用與購買方式。";
  const partner="我從仙加味官網四珍寶商品頁進來，想了解四珍寶的規格與購買方式。";
  const other=[
    "我從仙加味官網首頁進來，想了解目前產品怎麼選。",
    "我從仙加味官網怎麼選頁面進來，想請你幫我比較產品。",
    "我從仙加味商品總覽進來，想了解商品規格、供貨與購買方式。",
    "我從仙加味官網聯絡頁進來，想詢問產品、規格、使用方式或購買配送。",
    "我想詢問仙加味產品、規格、使用方式與購買配送。",
    "我想了解龜鹿飲30cc玻璃罐的價格與目前方案。",
    "我想了解龜鹿飲180cc鋁袋的價格與目前方案。",
    "我想詢問產品搭配方式。",
    "我想聯絡仙加味。",
    "我看了產品圖文整理，想確認規格與購買方式。"
  ];
  const menu=await ask(home,{cart:[]});
  assert.equal(menu.title,"仙加味｜請選擇服務");
  assert.deepEqual(Array.from(menu.buttons,b=>b.text),["看產品","幫我推薦","訂購與試喝","商家合作","找客服"]);
  const askMore=await ask(faq,{cart:[]});
  assert.deepEqual(Array.from(askMore.buttons,b=>b.text),["找客服","搜尋商品與問答","常見問題"]);
  const entries=[home,faq,directTrial,referral,product,partner,...other];
  const forms=[
    ["checkout",{step:"name"},"繼續填寫","取消"],
    ["checkout",{step:"address"},"繼續填寫","取消"],
    ["businessInquiry",{step:"details",data:{}},"繼續合作洽談","取消合作洽談"],
    ["merchantOrderInquiry",{step:"contact",data:{}},"繼續商家採購","取消商家採購"],
    ["merchantQuickOrder",{items:[],awaitingCustomQuantity:true},"商採清單","取消商採快捷"],
    ["consumerCustomQuantityId","guilu-gao","選擇數量｜guilu-gao","取消自訂數量"]
  ];
  for(const [key,draft,resume,cancel] of forms){
    for(const q of entries){
      const state={cart:[],[key]:JSON.parse(JSON.stringify(draft))};
      const before=JSON.stringify(state);
      const result=await ask(q,state);
      assert.equal(result.title,"目前仍在填寫資料",key+" "+q);
      assert.deepEqual(Array.from(result.buttons,b=>b.text),[resume,"找客服",cancel]);
      assert.equal(JSON.stringify(state),before,key+" "+q);
    }
  }
  const b2b="我從仙加味官網合作頁進來，想進行商家合作。";
  // Checkout already has a dedicated service-switch refusal. All the other
  // form types must also retain their draft when the same website CTA arrives.
  for (const [key,draft,resume,cancel] of forms) {
    const state={cart:[],[key]:JSON.parse(JSON.stringify(draft))},before=JSON.stringify(state);
    const result=await ask(b2b,state);
    if(key==="checkout")assert.match(result.text,/正在填寫/);
    else assert.deepEqual(Array.from(result.buttons,b=>b.text),[resume,"找客服",cancel]);
    assert.equal(JSON.stringify(state),before,key+" B2B");
  }
  for(const q of [home+ "其他",faq+"其他","臺北市測試路1號","商家資訊：測試門市","我從官網料理頁進來，想詢問產品料理與沖泡方式。"])
    assert.equal(websiteEntryRoutes.isCheckoutWebsitePrefill(q),false,q);
  const uncertain={checkout:{trial:true,crmUncertain:true,orderId:"SYNTHETIC"},cart:[]};
  const result=await ask(home,uncertain);
  assert.equal(result.type,"hold");
  assert.equal(result.orderId,"SYNTHETIC");
  console.log("PASS exact website general/FAQ/product/referral/trial/contact entry cards and "+entries.length*forms.length+" protected active form cases; retained real inputs, recipe exception and uncertain trial hold");
})().catch(error=>{console.error(error);process.exitCode=1;});

(async()=>{
  const ask=(text,state)=>aliasRoute({message:{type:"text",text},source:{userId:"synthetic"},replyToken:"offline"},state);
  const requests=[
    ["我要人工，試喝","human"],["想詢問購買方式、找客服","human"],["請不要下單","decline"],
    ["先不要訂購","decline"],["不用訂購","decline"],["不需要試喝","decline"],
    ["試喝還沒領到","after"],["我的試喝組還沒收到","after"]
  ];
  const forms=[["none",null],["checkout","繼續填寫"],["businessInquiry","繼續合作洽談"],
    ["merchantOrderInquiry","繼續商家採購"],["merchantQuickOrder","商採清單"],["consumerCustomQuantityId",null]];
  for(const [q,intent] of requests)for(const [key,resume] of forms){
    const draft={step:"address",data:{original:"fixture"}};
    const state={cart:["same"],...(key==="none"?{}:{[key]:key==="consumerCustomQuantityId"?"guilu-gao":draft})};
    const result=await ask(q,state);
    if(intent==="human")assert.equal(result.title,"仙加味｜人工客服",q);
    if(intent==="decline")assert.equal(result.title,"好的，先不進行這次申請或訂購",q);
    if(intent==="after")assert.ok(resume?result.title==="仙加味｜訂單與配送":/專人接續回覆/.test(result.text),q);
    assert.doesNotMatch(JSON.stringify(result),/申請試喝|立即下單|選擇配送|加入購物車/,q);
    assert.deepEqual(state.cart,["same"]);
    if(resume){
      assert.equal(state[key],draft);
      assert.deepEqual(draft,{step:"address",data:{original:"fixture"}});
      assert.equal(state.humanSupportPaused,true);
      assert.ok(result.buttons.some(b=>b.text===resume),q);
      assert.equal(await ask("17",state),true,q);
      assert.equal(await ask(resume,state),"fall-through",q);
      assert.equal(state.humanSupportPaused,undefined,q);
    }
    if(key==="consumerCustomQuantityId")assert.equal(state.consumerCustomQuantityId,undefined,q);
  }
  for(const q of ["我要人工，試喝","請不要下單","試喝還沒領到"]){
    const held={checkout:{trial:true,crmUncertain:true,orderId:"SYNTHETIC"}};
    const r=await ask(q,held);
    assert.ok(r.type==="hold"||/勿再次送出或重複付款/.test(r.text),q);
    assert.equal(held.checkout.orderId,"SYNTHETIC");
  }
  for(const q of ["不用找客服","找客服是怎麼回事？","不要下單可以先問價格嗎","台北市測試路1號","我想買龜鹿膏"]){
    const r=await ask(q,{cart:[]});
    assert.ok(!/先不進行這次申請或訂購|人工客服|訂單與配送/.test(r?.title||""),q);
  }
  assert.equal((await ask("試喝運費多少",{})).type,"trial-menu");
  assert.match((await ask("胸痛，我不要下單",{})).text,/119/);
  console.log("PASS explicit human, purchase refusal and missing trial: "+requests.length*forms.length+" protected cases, three uncertain-trial cases, five nonmatching cases, positive trial and health precedence");
})().catch(error=>{console.error(error);process.exitCode=1;});

(async()=>{
  // Direct-capacity checks independently execute the old product detector's
  // replacement and the actual handler's pre-form guard with no external side effects.
  const detector=runInNewContext(
    source.slice(source.indexOf("function drinkCapacityValues("),source.indexOf("function ownProductMentions("))+
    source.slice(source.indexOf("function detectProduct(text)"),source.indexOf("function trialShippingOptions()"))+
    "\ndetectProduct", {getProduct:id=>id});
  for(const q of ["130cc","130ml","80cc","龜鹿飲80cc","180cc玻璃罐","30cc鋁袋","130cc玻璃罐","龜鹿飲30鋁袋","30cc／180cc"]){
    assert.equal(detector(q),null,q);
  }
  for(const [q,id] of [["30cc","guilu-drink-30"],["180cc","guilu-drink-180"],["１８０ｍＬ","guilu-drink-180"],["30毫升","guilu-drink-30"],["龜鹿飲30","guilu-drink-30"],["龜鹿飲180","guilu-drink-180"],["龜鹿膏","guilu-gao"],["鹿茸粉","luerong-fen"]]){
    assert.equal(detector(q),id,q);
  }
  const ask=(text,state)=>aliasRoute({message:{type:"text",text},source:{userId:"synthetic"},replyToken:"offline"},state);
  const forms=[["checkout",{step:"name"}],["checkout",{step:"address"}],["businessInquiry",{step:"details",data:{}}],["merchantOrderInquiry",{step:"contact",data:{}}],["merchantQuickOrder",{items:[],awaitingCustomQuantity:true}],["consumerCustomQuantityId","guilu-gao"]];
  for(const [key,draft] of forms)for(const q of ["130cc","80ml","180cc玻璃罐","30cc鋁袋","請問龜鹿飲130cc價格","30cc","180ml","60ml"]){
    const state={cart:[],[key]:draft};
    const before=JSON.stringify(state);
    const result=await ask(q,state);
    assert.equal(result.title,"目前仍在填寫資料",key+q);
    assert.equal(JSON.stringify(state),before,key+q);
  }
  for(const q of ["台北市測試路130號","測試商家 30cc包裝批發需求","123","已經匯款"]){
    assert.equal(searchCards.customerSearchRequest(q),null,q);
  }
  assert.match((await ask("130cc喝完胸痛",{})).text,/119/);
  console.log("PASS precise direct-detector boundaries, 48 protected form cases, unrelated fields and medical priority");
})().catch(error=>{console.error(error);process.exitCode=1;});
