"use strict";
// Offline-only LINE latency contract: no secrets, customer data or HTTP calls.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const source=fs.readFileSync(require("node:path").join(__dirname,"server.js"),"utf8");
const catalog=fs.readFileSync(require("node:path").join(__dirname,"line-public-catalog-runtime.js"),"utf8");

assert.ok(source.includes("function schedulePublicCatalogRefresh()"));
assert.ok(source.includes("app.get(\"/healthz\", (_req, res) => {\n  // Existing Cloudflare heartbeat"));
assert.ok(source.includes("  schedulePublicCatalogRefresh();\n  res.json({"));
assert.ok(!source.includes("await publicCatalog.refresh()"),
  "Never await an external GitHub catalog request before replying to customers");
assert.match(catalog,/const PERIOD_MS = 15 \* 60 \* 1000/);
assert.match(catalog,/if \(activeRefresh\) return activeRefresh/);
assert.match(catalog,/snapshot\.products \|\| \[\]/);

const start=source.indexOf('  if (data.action === "products") {');
const end=source.indexOf('  if (data.action === "prices")',start);
assert.ok(start>0&&end>start,"Postback product route missing");
const branch=source.slice(start,end);
assert.match(branch,/schedulePublicCatalogRefresh\(\)/);
assert.match(branch,/return reply\(event.replyToken, productMenuReply\(\)\)/);
assert.doesNotMatch(branch,/await |saveCRM|pushOwnerAlert/);
const run=vm.runInNewContext('(async function(data,event,reply,productMenuReply,schedulePublicCatalogRefresh){'+branch+'})');

(async()=>{
 let backgroundRequests=0,replies=0;
 const neverFinishes=()=>{backgroundRequests++;return new Promise(()=>{});};
 let timer;
 try{
  const reply=run({action:"products"},{replyToken:"OFFLINE_FIXTURE"},
   async(_token,message)=>{replies++;return message;},
   ()=>({type:"text",text:"最近正式核准商品目錄"}),
   neverFinishes);
  const answer=await Promise.race([
   reply,
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("LINE blocked on remote catalog")),300)})
  ]);
  assert.equal(answer.text,"最近正式核准商品目錄");
  assert.equal(backgroundRequests,1);
  assert.equal(replies,1);
  console.log("PASS LINE approved product reply does not wait for remote catalog");
 }finally{clearTimeout(timer)}
})().catch(e=>{console.error(e);process.exitCode=1});

const fallbackStart=source.indexOf('function canUseTextFallback(error)');
const fallbackEnd=source.indexOf('// One LINE reply token may be accepted only once.',fallbackStart);
assert.ok(fallbackStart>0&&fallbackEnd>fallbackStart);
const canUseTextFallback=vm.runInNewContext(
 '('+source.slice(fallbackStart,fallbackEnd).trim()+')');
for(const uncertain of [
 {name:'AbortError',message:'unknown if delivered'},
 {status:502},{status:503},{status:504},{status:429},{status:401},
 {status:400},{status:400,body:{}},
 {status:400,body:{message:'Bad request'}},
 {status:400,body:{message:'Invalid reply token'}},
 {status:400,body:{message:'bad',details:[{property:'replyToken',message:'Invalid value'}]}}
])assert.equal(canUseTextFallback(uncertain),false,'Never retry a spent or uncertain reply token');
for(const definitelyRejected of [
 {status:400,body:{message:'Invalid messages[0].contents'}},
 {response:{status:400,data:{details:[{property:'messages[0].altText',message:'invalid'}]}}}
])assert.equal(canUseTextFallback(definitelyRejected),true,'A definitive invalid Flex payload may fall back to plain text');
assert.equal(canUseTextFallback({status:400,body:{message:'Bad request'}}),false);
assert.equal(canUseTextFallback({status:400,body:{message:'Invalid Flex payload'}}),false);
assert.match(source,/&&canUseTextFallback\(error\)/);
assert.doesNotMatch(source,/lastReplyError = typeof detail === "object"/);
assert.doesNotMatch(source,/JSON\.stringify\(fallbackDetail\)/);


// Offline mocked LINE SDK path: a definitively rejected Flex may be retried
// once as text; its successful acceptance must reset the health error flag.
const replyStart=source.indexOf('async function reply(token, messages)',fallbackEnd);
const replyEnd=source.indexOf('function productBubble(product)',replyStart);
assert.ok(replyStart>0&&replyEnd>replyStart,'Reply implementation anchor missing');
const makeReplyHarness=vm.runInNewContext([
 '(function(client){',
 'let lastReplyError=""; let lastReplySuccessAt="";',
 'const mainQuick=()=>[{label:"看產品",text:"看產品"}];',
 'const fallbackReplyText=()=>"仙加味已收到您的詢問";',
 source.slice(fallbackStart,replyEnd),
 'return {reply,get:()=>({lastReplyError,lastReplySuccessAt})};',
 '})'
].join('\n'),{Date,replyObservation:{attempt(){},acknowledge(){},failProvider(){}},console:{error(){},warn(){}}});
(async()=>{
 let attempts=0;
 const accepted=makeReplyHarness({async replyMessage({messages}){
   attempts++;
   if(attempts===1)throw {status:400,body:{message:'Invalid messages[0].contents'}};
   assert.equal(messages[0].type,'text');
   return {};
 }});
 assert.equal(await accepted.reply('offline-test-token',{type:'flex',altText:'仙加味',contents:{}}),true);
 assert.equal(attempts,2,'Definitively rejected Flex gets exactly one safe text fallback');
 assert.equal(accepted.get().lastReplyError,'','Successful recovery must clear stale failed state');
 assert.ok(accepted.get().lastReplySuccessAt,'Successful fallback must retain acknowledgement timestamp');
 let uncertainAttempts=0;
 const uncertain=makeReplyHarness({async replyMessage(){
   uncertainAttempts++;
   throw {status:503,body:{message:'Temporary failure'}};
 }});
 assert.equal(await uncertain.reply('offline-second-token',{type:'flex',altText:'仙加味',contents:{}}),false);
 assert.equal(uncertainAttempts,1,'Uncertain 5xx must not reuse a one-time reply token');
 assert.match(uncertain.get().lastReplyError,/503/);
 console.log('PASS LINE fallback success clears stale error while ambiguous 5xx never retries');
})().catch(error=>{console.error(error);process.exitCode=1});


// The LINE event source is not always an identifiable one-to-one customer.
// Simulate all supported event origins without loading credentials or sending.
const privateStart=source.indexOf('function isPrivateCustomerEvent(event) {');
const privateEnd=source.indexOf('async function handleLegacyPostback(event)',privateStart);
assert.ok(privateStart>0&&privateEnd>privateStart,"Private customer guard missing");
const handlers=vm.runInNewContext([
  '(function(reply,textMsg){',
  source.slice(privateStart,privateEnd),
  'return {isPrivateCustomerEvent,replyNonPrivateCustomerEvent};',
  '})'
].join('\n'))(
  async(token,msg)=>({token,msg}),
  text=>({type:'text',text})
);
const validUser={source:{type:'user',userId:'U0123456789abcdef0123456789abcdef'},replyToken:'FAKE_ONE_TO_ONE'};
assert.equal(handlers.isPrivateCustomerEvent(validUser),true);
for(const evt of [
  {source:{type:'user'}},
  {source:{type:'group',groupId:'Cgroup',userId:validUser.source.userId}},
  {source:{type:'group',groupId:'Cgroup'}},
  {source:{type:'room',roomId:'Rroom',userId:validUser.source.userId}},
  {source:{}},
  {}
])assert.equal(handlers.isPrivateCustomerEvent(evt),false,'Nonprivate input must not touch a customer cart');
(async()=>{
  const guarded=await handlers.replyNonPrivateCustomerEvent({
    source:{type:'group',groupId:'Cgroup'},replyToken:'OFFLINE_GROUP_TOKEN'
  });
  assert.equal(guarded.token,'OFFLINE_GROUP_TOKEN');
  assert.equal(guarded.msg.type,'text');
  assert.match(guarded.msg.text,/一對一聊天室/);
  assert.equal(await handlers.replyNonPrivateCustomerEvent({source:{type:'user'}}),false);
  console.log('PASS nonprivate LINE events never receive personal cart or order flow');
})().catch(e=>{console.error(e);process.exitCode=1});
assert.match(source,/if \(\(event\.type === "message" \|\| event\.type === "postback"\) &&\s+!isPrivateCustomerEvent\(event\)\)/);
assert.match(source,/result = await replyNonPrivateCustomerEvent\(event\)/);
assert.doesNotMatch(source,/getState\(event\.source\.userId \|\| "anonymous"\)/);
assert.equal((source.match(/getState\(event\.source\.userId\)/g)||[]).length,3);
assert.match(source,/const friendState = isPrivateCustomerEvent\(event\) \? getState\(event\.source\.userId\) : null;/);


// Safe free FAQ must use existing approved facts and leave unrelated,
// medical or potentially identifying questions to the existing routes.
const {matchApprovedFaq}=require("./line-approved-faq-runtime");
const expectedApproved=[
 ["龜鹿膏跟龜鹿飲差在哪裡","difference-gao-drink"],
 ["30cc和180cc有什麼不一樣","drink-30-vs-180"],
 ["龜鹿飲製作要多久","drink-shipping"],
 ["龜鹿飲可以微波嗎","warm-use"],
 ["龜鹿飲能直接喝嗎","drink-direct-use"],
 ["第一次買怎麼選","first-time-choice"],
 ["想送長輩選什麼好","gift-for-elder"],
 ["官網可以線上結帳嗎","online-purchase"]
];
for(const [question,id] of expectedApproved){
 const matched=matchApprovedFaq(question);
 assert.equal(matched?.id,id,question);
 assert.ok(matched.text.trim(),question);
}
for(const question of [
 "龜鹿飲對糖尿病有用嗎","我有高血壓能喝嗎","柒玄茶怎麼買",
 "龜鹿膠還有現貨嗎","今天營業到幾點","有沒有特價",
 "我的訂單在哪","商採數量｜5","龜鹿飲","人工客服"
])assert.equal(matchApprovedFaq(question),null,"Unsafe or stateful question must stay in existing flow: "+question);
const answers=require("./config/ai-commerce-answers.json");
const hours=answers.answers.find(x=>x.id==="business-hours")?.answer||"";
assert.match(hours,/輸入「營業時間」/);
assert.doesNotMatch(hours,/\b(?:10:00|10:30|09:30)\b/,
  "Static FAQ must not override the live PUBLIC_STORE_HOURS value");
assert.match(source,/const approvedFaq = matchApprovedFaq\(text\)/);
const aiBranch=source.indexOf("const approvedFaq = matchApprovedFaq(text)");
assert.ok(aiBranch>source.indexOf("if (state.checkout) return continueCheckout"));
assert.ok(aiBranch<source.indexOf("const product = detectProduct(text)"));

const comboStart=source.indexOf("function orderNoticeForCombo(combo) {");
const comboEnd=source.indexOf("function orderNoticeForCart(cart = [])",comboStart);
assert.ok(comboStart>0&&comboEnd>comboStart);
const comboFn=vm.runInNewContext(
 "(function(getProduct,MIXED_ORDER_NOTICE,DRINK_ORDER_NOTICE,READY_STOCK_ORDER_NOTICE){"+
 source.slice(comboStart,comboEnd)+"return orderNoticeForCombo;})"
)(
 id=>id==="drink"?{fulfillmentType:"made-to-order-drink",readyStock:false}:
     id==="stock"?{fulfillmentType:"ready-stock",readyStock:true}:null,
 "混合","飲品5～7個工作天","現貨依供貨");
assert.match(comboFn(null),/商品明細需由客服確認/);
assert.doesNotMatch(comboFn({products:[]}),/5～7個工作天/);
assert.match(comboFn({products:[{productId:"invalid"}]}),/商品明細需由客服確認/);
assert.equal(comboFn({products:[{productId:"drink"}]}),"飲品5～7個工作天");
assert.equal(comboFn({products:[{productId:"stock"}]}),"現貨依供貨");
assert.equal(comboFn({products:[{productId:"drink"},{productId:"stock"}]}),"混合");
console.log("PASS approved zero-cost FAQs, no static hours and empty-combo fulfillment fallback");


// Runtime security: no public LINE message may enroll a manager or log PII.
// Use a fully stubbed LINE client: no external network, credentials or data.
const ownerSource=fs.readFileSync(require("node:path").join(__dirname,"line-owner-alert-runtime.js"),"utf8");
assert.doesNotMatch(ownerSource,/process\.env\.OWNER_LINE_USER_ID\s*=/);
assert.doesNotMatch(ownerSource,/console\.log\(\x60\[XJW_OWNER_BIND\]/);
assert.match(ownerSource,/event\?\.source\?\.type !== "user"/);
for(const marker of ["[XJW_QUOTE_REQUEST]","[XJW_APPROVED_MERCHANT_ALERT]","[XJW_MERCHANT_INQUIRY_ALERT]",
 "[XJW_PARTNER_ALERT]","[XJW_LINE_EVENT_FALLBACK]"])
  assert.ok(source.includes(marker),"Missing privacy-safe diagnostic: "+marker);
assert.doesNotMatch(source,/error:\s*String\(error\?\.message \|\| error\)/);
assert.doesNotMatch(source,/stack:\s*String\(error\?\.stack/);
assert.doesNotMatch(source,/console\.error\("[XJW_CRM_WRITE]"\s*,?\s*error/);

function fakeOwnerRuntime(env,captures){
 const context={
   module:{exports:{}},process:{env},
   console:{log:(...args)=>captures.logs.push(args.join(" ")),
     warn:(...args)=>captures.logs.push(args.join(" ")),
     error:(...args)=>captures.logs.push(args.join(" "))},
   Date,Promise,
   require:(id)=>{if(id==="./line-source-attribution") return {ownerOriginSummary:()=> "客源：尚未取得客戶自述來源"};
     assert.equal(id,"@line/bot-sdk");
     return {messagingApi:{MessagingApiClient:class {
       async pushMessage(request){
         captures.pushes.push(request);
         if(captures.fail)throw Error("private phone 0912345678, full customer request");
       }
     }}};
   }
 };
 vm.runInNewContext(ownerSource,context);
 return context.module.exports;
}
(async()=>{
 const privateId="U1234567890abcdefghijklmnopqrstuv";
 const own={logs:[],pushes:[]};
 const env={CHANNEL_ACCESS_TOKEN:"OFFLINE_FAKE_TOKEN"};
 const mod=fakeOwnerRuntime(env,own);
 mod.inspectEvents({body:{events:[{
   type:"message",message:{type:"text",text:"綁定人工客服通知"},
   source:{type:"user",userId:privateId}}]}});
 assert.equal(env.OWNER_LINE_USER_ID,undefined,"Customer-controlled manager binding must remain prohibited");
 assert.equal(own.pushes.length,0);
 assert.ok(!own.logs.join(" ").includes(privateId),"Never print private source LINE user ID");
 const guarded={logs:[],pushes:[]};
 const checked=fakeOwnerRuntime({
   CHANNEL_ACCESS_TOKEN:"OFFLINE_FAKE_TOKEN",OWNER_LINE_USER_ID:"U_PRIVATE_OWNER"
 },guarded);
 checked.inspectEvents({body:{events:[{
   type:"message",message:{type:"text",text:"人工客服"},
   source:{type:"group",groupId:"C_GROUP",userId:privateId}}]}});
 await Promise.resolve();await Promise.resolve();
 assert.equal(guarded.pushes.length,0,"Group messages may not trigger owner alerts");
 checked.inspectEvents({body:{events:[{
   type:"message",message:{type:"text",text:"人工客服"},
   source:{type:"user",userId:privateId}}]}});
 await Promise.resolve();await Promise.resolve();
 assert.equal(guarded.pushes.length,1,"Configured owner still receives legitimate 1:1 alerts");
 assert.equal(guarded.pushes[0].to,"U_PRIVATE_OWNER");
 assert.ok(!guarded.logs.join(" ").includes(privateId));
 checked.inspectEvents({body:{events:[{
   type:"message",webhookEventId:"OFFLINE_SUPPORT_CATEGORY",message:{type:"text",text:"客服｜訂單與配送"},
   source:{type:"user",userId:privateId}}]}});
 checked.inspectEvents({body:{events:[{
   type:"message",webhookEventId:"OFFLINE_SUPPORT_CATEGORY",message:{type:"text",text:"客服｜訂單與配送"},
   source:{type:"user",userId:privateId}}]}});
 checked.inspectEvents({body:{events:[{
   type:"message",webhookEventId:"OFFLINE_SUPPORT_BACK",message:{type:"text",text:"客服分類"},
   source:{type:"user",userId:privateId}}]}});
 await Promise.resolve();await Promise.resolve();
 assert.equal(guarded.pushes.length,2,"Category alerts once; category-return does not consume another push");
 assert.match(guarded.pushes[1].messages[0].text,/客服｜訂單與配送/);

 const fail={logs:[],pushes:[],fail:true};
 const failing=fakeOwnerRuntime({CHANNEL_ACCESS_TOKEN:"OFFLINE_FAKE_TOKEN",
   OWNER_LINE_USER_ID:"U_PRIVATE_OWNER"},fail);
 failing.inspectEvents({body:{events:[{
   type:"message",message:{type:"text",text:"人工客服"},
   source:{type:"user",userId:privateId}}]}});
 await Promise.resolve();await Promise.resolve();await new Promise(resolve=>setImmediate(resolve));
 assert.ok(!fail.logs.join(" ").includes("0912345678"),"No raw private SDK failure in logs");
 console.log("PASS: owner binding blocked, groups ignored, configured owner preserved, private errors redacted");
})().catch(e=>{console.error(e);process.exitCode=1});


// Partner cooperation inquiries: only clear state after a confirmed owner
// receipt and never notify twice while a previous push is still pending.
const partnerStart=source.indexOf('    if (!durableInquiryEnabled && inquiry.step === "confirm" && text === "確認送出合作洽談") {');
const partnerStop=source.indexOf('\n  }\n\n  // 合作表單確認階段',partnerStart);
assert.ok(partnerStart>0&&partnerStop>partnerStart);
const partnerBlock=source.slice(partnerStart,partnerStop);
const partnerFactory=vm.runInNewContext(
 '(function({reply,textMsg,choiceCard,mainQuick,withLineLoadingIndicator,ownerAlert}){'+
 'return async function confirmPartner(event,state,text){'+
 'const inquiry=state.businessInquiry;const durableInquiryEnabled=false;'+partnerBlock+
 'return null; };})',
 {console:{error(){}}}
);
const stubPartner={
 reply:async(_token,msg)=>msg,
 textMsg:(text,buttons=[])=>({text,buttons}),
 mainQuick:()=>[{label:"看產品",text:"看產品"}],
 withLineLoadingIndicator:(_event,run)=>run(),
 ownerAlert:{pushOwnerAlert:async()=>false}
};
(async()=>{
 const incoming=()=>({businessInquiry:{step:"confirm",data:{
   category:"品牌合作",business:"OFFLINE_TEST_MERCHANT",details:"核准規格洽談"
 }}});
 const e={replyToken:"OFFLINE_MERCHANT_TOKEN",source:{type:"user",userId:"U"+"1".repeat(32)}};
 const failState=incoming();
 const fail=await partnerFactory(stubPartner)(e,failState,"確認送出合作洽談");
 assert.ok(failState.businessInquiry,"Failed owner push must preserve customer inquiry");
 assert.match(fail.text,/尚未確認送達/);
 assert.ok(fail.buttons.some(b=>b.text==="確認送出合作洽談"));
 const succeed=incoming();
 const success=await partnerFactory({...stubPartner,ownerAlert:{pushOwnerAlert:async()=>true}})
   (e,succeed,"確認送出合作洽談");
 assert.equal(succeed.businessInquiry,undefined,"Only confirmed success clears state");
 assert.match(success.text,/已送出/);
 let finish,sendCount=0;
 const pending=new Promise(resolve=>{finish=resolve});
 const concurrent=incoming();
 const fn=partnerFactory({...stubPartner,ownerAlert:{pushOwnerAlert:()=>{
   sendCount++;return pending;
 }}});
 const first=fn(e,concurrent,"確認送出合作洽談");
 const duplicate=await fn(e,concurrent,"確認送出合作洽談");
 assert.equal(sendCount,1,"Concurrent repeated click must not resend merchant inquiry");
 assert.match(duplicate.text,/正在確認送達/);
 finish(true);
 await first;
 assert.equal(concurrent.businessInquiry,undefined);
 console.log("PASS partner inquiry retained after failed alert and sent only once after confirmed owner receipt");
})().catch(e=>{console.error(e);process.exitCode=1});


// Signed LINE redeliveries carry the same webhookEventId. A duplicate
// must NOT push an extra owner alert, even if the first push is in flight.
assert.match(ownerSource,/claimOwnerAlertEvent\(event\)/);
assert.match(ownerSource,/OWNER_ALERT_RECEIPT_LIMIT/);
(async()=>{
 const receiptEnv={CHANNEL_ACCESS_TOKEN:"OFFLINE_FAKE_TOKEN",
   OWNER_LINE_USER_ID:"U_PRIVATE_OWNER"};
 const receiptHistory={logs:[],pushes:[]};
 const receiptRuntime=fakeOwnerRuntime(receiptEnv,receiptHistory);
 const shared={webhookEventId:"OFFLINE_WEBHOOK_SAME_EVENT",
   type:"message",message:{type:"text",text:"人工客服"},
   source:{type:"user",userId:"U"+"1".repeat(32)}};
 receiptRuntime.inspectEvents({body:{events:[shared,shared]}});
 receiptRuntime.inspectEvents({body:{events:[{...shared}]}});
 await Promise.resolve();await Promise.resolve();
 assert.equal(receiptHistory.pushes.length,1,
   "Retries and duplicated webhook events must not repeat owner push");
 const next={...shared,webhookEventId:"OFFLINE_WEBHOOK_DIFFERENT_EVENT"};
 receiptRuntime.inspectEvents({body:{events:[next]}});
 await Promise.resolve();await Promise.resolve();
 assert.equal(receiptHistory.pushes.length,2,
   "A new separate customer request must still alert owner");
 console.log("PASS one manager alert per webhook ID, including in-flight redelivery");
})().catch(e=>{console.error(e);process.exitCode=1});


// Customer quotation alerts must be guarded exactly like trial CRM writes.
// This uses only stubs and an in-memory pending promise (no LINE API call).
const quoteStart=source.indexOf('    if (!checkout.trial) {',source.indexOf('async function continueCheckout('));
const quoteStop=source.indexOf('    // 訂單送出前依最新已核准售價',quoteStart);
assert.ok(quoteStart>0&&quoteStop>quoteStart,'Customer quotation block missing');
const quoteBlock=source.slice(quoteStart,quoteStop);
assert.match(quoteBlock,/checkout\.sending = true;\s+let sent;/);
assert.match(quoteBlock,/finally\s*\{\s*checkout\.sending = false;/);
const quoteHandler=vm.runInNewContext(
 '(function({reply,textMsg,choiceCard,mainQuick,withLineLoadingIndicator,ownerAlert}){'+
 'return async function quote(event,state){'+
 'const checkout=state.checkout;'+
 'if(checkout.sending)return {busy:true};'+
 'const finalNotice="OFFLINE_NOTICE";'+quoteBlock+
 'return null;};})',
 {console:{error(){}}}
);
const stubQuote={
 reply:async(_token,message)=>message,
 textMsg:(text,buttons=[])=>({text,buttons}),
 choiceCard:(title,text,buttons)=>({title,text,buttons}),
 mainQuick:()=>[{label:'看產品',text:'看產品'}],
 withLineLoadingIndicator:(_event,run)=>run(),
 ownerAlert:{pushOwnerAlert:async()=>false}
};
(async()=>{
 const event={replyToken:'OFFLINE_ONLY',source:{type:'user',userId:'U'+'a'.repeat(32)}};
 const makeState=()=>({cart:[{name:'龜鹿膏',qty:1,unit:'罐'}],checkout:{
   trial:false,step:'confirm',name:'離線測試',phone:'09xxxxxxxx',
   payment:'貨到付款',shipping:'宅配',address:'測試地址',sending:false
 }});
 let sendCount=0,finish;
 const pending=new Promise(resolve=>{finish=resolve});
 const state=makeState();
 const handler=quoteHandler({...stubQuote,ownerAlert:{pushOwnerAlert:()=>{
   sendCount++;return pending;
 }}});
 const first=handler(event,state);
 assert.equal(state.checkout.sending,true,'Set busy flag before the first await');
 const second=await handler(event,state);
 assert.equal(second?.busy,true,'Concurrent quote should return an explicit busy response');
 assert.equal(sendCount,1,'Concurrent taps must not send the same quote twice');
 finish(false);
 const failed=await first;
 assert.equal(state.checkout.sending,false,'Clear busy state after failed attempt');
 assert.equal(state.cart.length,1,'Keep original cart after no acknowledgement');
 assert.match(failed.text,/需求暫未確認送達/);
 assert.ok(failed.buttons.some(x=>x.text==='確認送出'));
 const confirmed=makeState();
 const success=await quoteHandler({...stubQuote,ownerAlert:{pushOwnerAlert:async()=>true}})(event,confirmed);
 assert.equal(confirmed.checkout,null,'Clear checkout only after successful manager ACK');
 assert.equal(confirmed.cart.length,0);
 assert.match(success.text,/選購需求已送出/);
 console.log('PASS customer quote suppresses concurrent pushes and retains cart on failure');
})().catch(err=>{console.error(err);process.exitCode=1});


// Webhook events and reply tokens are single-use. A failed/ambiguous API ACK
// MUST NOT remove the dedup receipt and repeat external side effects.
const receiptStart=source.indexOf('const processedWebhookEvents = new Map();');
const receiptEnd=source.indexOf('const DATA = loadData();',receiptStart);
assert.ok(receiptStart>0&&receiptEnd>receiptStart,'Signed webhook dedup helpers not found');
const receipts=vm.runInNewContext([
 '(function(){',source.slice(receiptStart,receiptEnd),
 'return {beginWebhookEvent,finishWebhookEvent,processedWebhookEvents,processingWebhookEvents,WEBHOOK_EVENT_TTL_MS};','})()'
].join('\n'),{Map,Set,Date});
assert.equal(receipts.WEBHOOK_EVENT_TTL_MS,30*60*1000,'Cover LINE 20-minute redelivery window');
const ev={webhookEventId:'OFFLINE_UNCERTAIN_EVENT',replyToken:'OFFLINE_SINGLE_USE_REPLY'};
assert.equal(receipts.beginWebhookEvent(ev),true);
assert.equal(receipts.beginWebhookEvent(ev),false,'Block concurrent processing of same event');
receipts.finishWebhookEvent(ev,false);
assert.equal(receipts.processingWebhookEvents.size,0);
assert.equal(receipts.beginWebhookEvent(ev),false,
 'Do not repeat an uncertain reply token or CRM write after ACK failure');
assert.equal(receipts.beginWebhookEvent({webhookEventId:'OFFLINE_NEW_MESSAGE'}),true,
 'A genuinely new customer message may still be answered');
const succeeded={webhookEventId:'OFFLINE_CONFIRMED_EVENT'};
assert.equal(receipts.beginWebhookEvent(succeeded),true);
receipts.finishWebhookEvent(succeeded,true);
assert.equal(receipts.beginWebhookEvent(succeeded),false,'Also suppress successful duplicate deliveries');
assert.equal(receipts.beginWebhookEvent({}),true,
 'Older signature-verified events without IDs retain existing compatibility');
receipts.processedWebhookEvents.set(ev.webhookEventId,Date.now()-31*60*1000);
assert.equal(receipts.beginWebhookEvent(ev),true,'Old in-memory IDs expire to limit memory');
console.log('PASS webhook redelivery never resends an uncertain one-time reply or CRM action');


// One-use token claim across reply handler paths, including SDK uncertainty.
// A malformed Flex can still fall back once INSIDE its original invocation.
assert.match(source,/function claimReplyToken\(token\)/);
assert.match(source,/if \(!claimReplyToken\(token\)\)/);
(async()=>{
  let attempts=0, release;
  const pending = new Promise(resolve=>{release=resolve});
  const harness=makeReplyHarness({async replyMessage(){
    attempts++;
    await pending;
    return {};
  }});
  const first=harness.reply("OFFLINE_SHARED_TOKEN",{type:"text",text:"仙加味"});
  assert.equal(await harness.reply("OFFLINE_SHARED_TOKEN",{type:"text",text:"重複"}),
    false,"Concurrent handler must not spend the same reply token twice");
  assert.equal(attempts,1);
  release();
  assert.equal(await first,true);
  assert.equal(await harness.reply("OFFLINE_SHARED_TOKEN",{type:"text",text:"再次"}),
    false,"A previously acknowledged reply token is already used");
  assert.equal(attempts,1);
  let failedRequests=0;
  const ambiguous=makeReplyHarness({async replyMessage(){
    failedRequests++;
    throw {status:503};
  }});
  assert.equal(await ambiguous.reply("OFFLINE_AMBIGUOUS_TOKEN",{type:"text",text:"第一次"}),false);
  assert.equal(await ambiguous.reply("OFFLINE_AMBIGUOUS_TOKEN",{type:"text",text:"第二次"}),false);
  assert.equal(failedRequests,1,"Unknown 5xx ACK must not trigger a second SDK request");
  assert.equal(await ambiguous.reply("  ",{type:"text",text:"空白token"}),false);
  assert.equal(failedRequests,1);
  let malformedAttempts=0;
  const malformed=makeReplyHarness({async replyMessage({messages}){
    malformedAttempts++;
    if(malformedAttempts===1)throw {status:400,body:{message:"Invalid messages[0].contents"}};
    assert.equal(messages[0].type,"text");
    return {};
  }});
  assert.equal(await malformed.reply("OFFLINE_FLEX_TOKEN",{type:"flex",altText:"仙加味",contents:{}}),true);
  assert.equal(malformedAttempts,2,"Definitive invalid Flex retains one text fallback");
  assert.equal(await malformed.reply("OFFLINE_FLEX_TOKEN",{type:"text",text:"no resend"}),false);
  assert.equal(malformedAttempts,2,"Successful fallback cannot be repeated across handler paths");
  console.log("PASS one-time LINE reply token protected across async routes and ambiguous failures");
})().catch(e=>{console.error(e);process.exitCode=1});


// Approved owner handoff must retain full quote details instead of
// truncating the entire checkout to 80 chars. Only the configured owner
// receives contact information; the SDK payload is never logged.
(async()=>{
 const ownerConfig={CHANNEL_ACCESS_TOKEN:"OFFLINE_FAKE_TOKEN",
   OWNER_LINE_USER_ID:"U_PRIVATE_OWNER"};
 const quiet={logs:[],pushes:[]};
 const dispatch=fakeOwnerRuntime(ownerConfig,quiet);
 const sample={source:{type:"user",userId:"U"+"3".repeat(32)}};
 const quote="【LINE 選購需求｜待人工報價】\n"+
  "龜鹿膏 × 3罐\n聯絡人：離線測試客戶\n電話：0912345678\n"+
  "付款偏好：貨到付款\n配送：宅配\n地址：離線測試中正路123號\n"+
  "價格、優惠、運費及正式訂單均待人工確認。";
 assert.ok(quote.length>80,"Fixture exercises actual old truncation");
 assert.equal(await dispatch.pushOwnerAlert(sample,quote),true);
 assert.equal(quiet.pushes.length,1);
 assert.equal(quiet.pushes[0].to,"U_PRIVATE_OWNER");
 const customerMessage=quiet.pushes[0].messages[0].text;
 assert.match(customerMessage,/新商品詢價／待人工報價/);
 assert.match(customerMessage,/龜鹿膏 × 3罐/);
 assert.match(customerMessage,/聯絡人：離線測試客戶/);
 assert.match(customerMessage,/電話：0912345678/);
 assert.match(customerMessage,/地址：離線測試中正路123號/);
 assert.match(customerMessage,/尚未成立正式訂單/);
 assert.ok(customerMessage.length<5000,"LINE push text stays below message limit");
 assert.ok(!quiet.logs.join("\n").includes("0912345678"),
  "Customer data must not appear in application logs");
 const partner="【商家合作洽談】\n合作類型：經銷\n商家與聯絡方式："
  +"合作方".repeat(180)+"\n需求：產品包裝及配送期詢問";
 assert.equal(await dispatch.pushOwnerAlert(sample,partner),true);
 assert.match(quiet.pushes[1].messages[0].text,/產品包裝及配送期詢問/,
  "Merchant notice must not lose long final request details");
 const ordinary="人工客服"+"測試擴充內容".repeat(55);
 assert.equal(await dispatch.pushOwnerAlert(sample,ordinary),true);
 assert.doesNotMatch(quiet.pushes[2].messages[0].text,/測試擴充內容(?:測試擴充內容){20}/,
  "Ordinary chat content must remain bounded to short human-handoff text");
 const blocked={logs:[],pushes:[]};
 assert.equal(await fakeOwnerRuntime({CHANNEL_ACCESS_TOKEN:"OFFLINE_FAKE_TOKEN"},blocked)
  .pushOwnerAlert(sample,quote),false,"Unconfigured owner must not receive PII");
 assert.equal(blocked.pushes.length,0);
 console.log("PASS full owner-only purchase quote and merchant details without customer PII logs");
})().catch(e=>{console.error(e);process.exitCode=1});

// Trial checkout uses its own item; a customer may keep an unrelated retail cart.
assert.match(source,/const navigation = state\.checkout \? checkoutNavigationReply\(state, text\) : null;\s+if \(navigation\) return reply[\s\S]{0,100}if \(state\.checkout\) return continueCheckout/);
const trialStart=source.indexOf("function trialCheckoutHold(state)");
const trialHelpersEnd=source.indexOf("async function saveCRM(",trialStart);
const trialNext=source.indexOf("async function continueCheckout(");
const trialNextEnd=source.indexOf("// Only a one-to-one LINE chat",trialNext);
assert.ok(trialStart>0&&trialHelpersEnd>trialStart&&trialNext>trialHelpersEnd&&trialNextEnd>trialNext);
const trialFlowFactory=vm.runInNewContext(
  "(function({DATA,trialShippingOption,flexCard,textMsg,mainQuick,reply,orderNoticeForCart,cartTotal,money,sanitizeUserText,hasUnavailableCombo,cartFlex,saveCRM,withLineLoadingIndicator,require,productMenuReply,recommendReply,comboMenuReply,faqReply}){"+
  source.slice(trialStart,trialHelpersEnd)+source.slice(trialNext,trialNextEnd)+
  "return {startTrialCheckout,startCheckout,continueCheckout,checkoutNavigationReply};})");
const testTrialShipment={id:"shop",label:"7-11店到店",fee:60};
const testTrialEvent={webhookEventId:"OFFLINE_TRIAL_1",replyToken:"offline-trial",source:{type:"user",userId:"U"+"d".repeat(32)}};
const fixtureRetail=()=>[{id:"guilu-gao",name:"龜鹿膏",qty:1,total:1800,unit:"罐"}];

const menuGuardStart=source.indexOf('  if (text === "訂購與試喝")');
const menuGuardEnd=source.indexOf('  // 合作資格',menuGuardStart);
assert.ok(menuGuardStart>0&&menuGuardEnd>menuGuardStart&&menuGuardEnd<source.indexOf("const navigation = state.checkout ? checkoutNavigationReply"));
const menuDuringCheckout=vm.runInNewContext("(function(state,text){const event={replyToken:'offline'};const supportTopic=/^客服｜(商品與用法|價格與優惠|訂單與配送|商家合作)$/.exec(text);const reply=(_token,card)=>card,textMsg=(text,buttons)=>({text,buttons}),mainQuick=()=>[],purchaseServiceReply=()=>({title:'訂購與試喝'}),trialCheckoutHold=()=>null,flexCard=(title,text,buttons)=>({title,text,buttons});"+source.slice(menuGuardStart,menuGuardEnd)+"})");
const menuState={cart:fixtureRetail(),checkout:{trial:true,step:"name",name:""}};
const beforeMenus=JSON.stringify(menuState);
assert.equal(menuDuringCheckout(menuState,"訂購與試喝").title,"訂購與試喝");
assert.equal(menuDuringCheckout(menuState,"我要人工客服").title,"仙加味｜人工客服");
assert.equal(menuDuringCheckout(menuState,"官方客服留言").title,"仙加味｜人工客服");
assert.equal(menuDuringCheckout(menuState,"客服｜商品與用法").title,"仙加味｜商品與用法");
assert.equal(menuDuringCheckout(menuState,"客服分類").title,"仙加味｜人工客服");
assert.equal(menuDuringCheckout(menuState,"聯絡我們").title,"仙加味｜聯絡我們");
assert.match(menuDuringCheckout(menuState,"商家合作").text,/先完成或取消/);
assert.equal(menuState.humanSupportPaused,true);
delete menuState.humanSupportPaused;
assert.equal(JSON.stringify(menuState),beforeMenus,"上游入口不得把指令填入收件資料");
const fakeTrialFlow=saveCRM=>trialFlowFactory({
  DATA:{trialCampaign:{contents:"30cc小玻璃罐×3罐"}},trialShippingOption:id=>id==="shop"?testTrialShipment:null,
  flexCard:(title,text,actions)=>({title,text,actions}),textMsg:(text,actions)=>({text,actions}),mainQuick:()=>[],reply:(_token,message)=>message,
  orderNoticeForCart:()=>"離線交期",cartTotal:items=>items.reduce((n,item)=>n+item.total,0),money:n=>"NT$"+n,
  sanitizeUserText:s=>s,hasUnavailableCombo:()=>false,cartFlex:()=>({title:"購買清單"}),productMenuReply:()=>({title:"看產品"}),recommendReply:()=>({title:"幫我推薦"}),comboMenuReply:()=>({title:"搭配組合"}),faqReply:()=>({title:"常見問題"}),saveCRM,withLineLoadingIndicator:(_event,run)=>run(),require
});
// Exercise the actual website-prefill dispatch branch and checkout input parser offline.
const sourceAttribution=require("./line-source-attribution");
const webGuardStart=source.indexOf("  if ((supportResume || state.consumerCustomQuantityId) && (sourceAttribution.isCheckoutWebsitePrefill(incomingText) ||");
const webGuardEnd=source.indexOf("  // A broad website inquiry",webGuardStart);
assert.ok(webGuardStart>0&&webGuardEnd>webGuardStart);
assert.match(source,/const incomingText = sanitizeUserText\(event\.message\.text, 500\)/);
const routeCheckout=vm.runInNewContext(
  "(async function({state,incomingText,event,sourceAttribution,trialCheckoutHold,trialCheckoutHoldReply,reply,textMsg,choiceCard,checkoutNavigationReply,continueCheckout}){"+
  "let text = sourceAttribution.normalizeProductEntry(sourceAttribution.normalizeBusinessEntry(incomingText));"+
  "const supportResume=state.checkout?{label:'繼續原填寫',text:'繼續填寫',cancel:'取消'}:null;"+
  "const followup=null,questionAction=null,searchRequest=null,compoundQuestion=null,explicitQuestion=null,isShortServiceHint=()=>false;"+
  source.slice(webGuardStart,webGuardEnd)+
  "const navigation=state.checkout?checkoutNavigationReply(state,text):null;if(navigation)return reply(event.replyToken,navigation);"+
  "if (state.checkout) return continueCheckout(event, state, text);return null;})");
(async()=>{
  const fake=fakeTrialFlow(()=>{throw Error("Must not send an order while filling");});
  const run=(state,incomingText)=>routeCheckout({
    state,incomingText,event:testTrialEvent,sourceAttribution,
    trialCheckoutHold:()=>null,trialCheckoutHoldReply:()=>{throw Error("Unexpected pending receipt");},
    reply:(_token,message)=>message,textMsg:(text,actions)=>({text,actions}),
    choiceCard:(title,text,actions)=>({title,text,actions}),
    checkoutNavigationReply:fake.checkoutNavigationReply,continueCheckout:fake.continueCheckout
  });
  const knownPrefills=[
    "我從仙加味官網龜鹿膏商品頁進來，我想了解龜鹿膏100g的使用與購買方式。",
    "我從仙加味官網龜鹿飲30cc玻璃罐商品頁進來，我想了解龜鹿飲30cc玻璃罐的使用、交期與購買方式。",
    "我從仙加味官網龜鹿飲180cc鋁袋商品頁進來，我想了解龜鹿飲180cc鋁袋的使用、交期與購買方式。",
    "我從仙加味官網鹿茸粉商品頁進來，我想了解鹿茸粉75g的使用與購買方式。",
    "我從仙加味官網試喝頁進來，想申請龜鹿飲30cc試喝組。",
    "我想申請龜鹿飲30cc試喝組。",
    "我是經親友介紹認識仙加味，想申請龜鹿飲30cc試喝組。",
    "我想了解龜鹿飲30cc玻璃罐的價格與目前方案。",
    "我想了解龜鹿飲180cc鋁袋的價格與目前方案。",
    ...sourceAttribution.PARTNER_ENTRY_PREFILLS.map(entry=>entry.message),
    "我從仙加味官網進來，想詢問產品、試喝、購買或合作。",
    "我看了常見問題，還有問題想詢問。"
  ];
  for(const incoming of knownPrefills){
    const draft={cart:fixtureRetail(),checkout:{step:"name",trial:false,payment:"匯款",shipping:"宅配"}};
    for(const step of ["name","address"]){
      draft.checkout.step=step;
      const before=JSON.stringify(draft);
      const result=await run(draft,incoming);
      assert.match(result.text,/原資料已保留/);
      assert.deepEqual(Array.from(result.actions,a=>a.text),["繼續填寫","找客服","取消"]);
      assert.equal(JSON.stringify(draft),before,"Exact website CTA must not alter checkout or cart");
    }
    assert.equal(await run({cart:[],checkout:null},incoming),null,"No active checkout may consume website routing");
  }
  const trialDraft={cart:fixtureRetail(),checkout:null};
  fake.startTrialCheckout(trialDraft,"shop");
  const trialBefore=JSON.stringify(trialDraft);
  assert.match((await run(trialDraft,knownPrefills[6])).text,/原資料已保留/);
  assert.equal(JSON.stringify(trialDraft),trialBefore,"Referral CTA must not reset in-progress trial");
  assert.equal(sourceAttribution.isCheckoutWebsitePrefill("試喝路一段"),false);
  assert.equal(sourceAttribution.isCheckoutWebsitePrefill(knownPrefills[6]+"其他"),false,"Exact allowlist, not keyword interception");
  const ordinary={cart:fixtureRetail(),checkout:{step:"name",trial:false,payment:"匯款",shipping:"宅配"}};
  await run(ordinary,"測試甲");
  assert.equal(ordinary.checkout.name,"測試甲");
  assert.equal(ordinary.checkout.step,"phone");
  ordinary.checkout.phone="0900000000";
  ordinary.checkout.step="address";
  assert.equal((await run(ordinary,"試喝路一段100號")).title,"確認選購需求");
  assert.equal(ordinary.checkout.address,"試喝路一段100號");
  console.log("PASS website product/trial prefills never become checkout fields");
})().catch(error=>{console.error(error);process.exitCode=1;});

(async()=>{
  const cancelled={cart:fixtureRetail(),checkout:null};
  const retail=JSON.stringify(cancelled.cart);
  let count=0, payload, resolveCRM;
  const fake=fakeTrialFlow(p=>{count++;payload=p;return new Promise(resolve=>{resolveCRM=resolve});});
  assert.match(fake.startTrialCheckout(cancelled,"shop").text,/免費|僅收/);
  assert.equal(JSON.stringify(cancelled.cart),retail,"選配送不可覆蓋購買清單");
  const openTrial=JSON.stringify(cancelled.checkout);
  assert.equal(fake.checkoutNavigationReply(cancelled,"看產品").title,"看產品");
  assert.equal(fake.checkoutNavigationReply(cancelled,"查看購買清單").title,"購買清單");
  assert.equal(fake.checkoutNavigationReply(cancelled,"幫我推薦").title,"幫我推薦");
  assert.equal(fake.checkoutNavigationReply(cancelled,"搭配組合").title,"搭配組合");
  assert.equal(fake.checkoutNavigationReply(cancelled,"常見問題").title,"常見問題");
  assert.match(fake.checkoutNavigationReply(cancelled,"開始結帳").text,/購買清單未變動/);
  assert.match(fake.checkoutNavigationReply(cancelled,"清空購物車").text,/購買清單未變動/);
  assert.match(fake.checkoutNavigationReply(cancelled,"返回主選單").title,/填寫已保留/);
  assert.equal(JSON.stringify(cancelled.checkout),openTrial,"導覽不能被當作姓名、電話或地址");
  assert.equal(fake.checkoutNavigationReply(cancelled,"離線測試姓名"),null);
  await fake.continueCheckout(testTrialEvent,cancelled,"離線測試");
  assert.equal(cancelled.checkout.step,"phone");
  assert.equal(fake.startTrialCheckout(cancelled,"shop").title,"試喝資料填寫中");
  assert.equal(cancelled.checkout.step,"phone","再次點配送不能清掉已填寫資料");
  assert.equal(fake.startCheckout(cancelled).title,"試喝資料填寫中");
  assert.equal(cancelled.checkout.trial,true,"非試喝結帳不能覆寫試喝申請");
  const cancellation=await fake.continueCheckout(testTrialEvent,cancelled,"取消");
  assert.match(cancellation.text,/原購買清單不受影響/);
  assert.equal(cancelled.checkout,null);assert.equal(JSON.stringify(cancelled.cart),retail);assert.equal(count,0);
  const activePurchase={cart:fixtureRetail(),checkout:{step:"phone",trial:false}};
  assert.equal(fake.startTrialCheckout(activePurchase,"shop").title,"選購資料填寫中");
  assert.equal(activePurchase.checkout.step,"phone");
  const retailSummaryState={cart:fixtureRetail(),checkout:{step:"address",trial:false,name:"離線測試",phone:"0900000000",payment:"匯款",shipping:"宅配"}};
  const retailSummary=await fake.continueCheckout(testTrialEvent,retailSummaryState,"離線測試地址");
  assert.equal(retailSummary.title,"確認選購需求");
  assert.match(retailSummary.text,/購買商品：\n龜鹿膏 × 1罐/);
  assert.match(retailSummary.text,/NT\$1800.*尚未成立訂單/);
  const state={cart:fixtureRetail(),checkout:null};
  fake.startTrialCheckout(state,"shop");
  await fake.continueCheckout(testTrialEvent,state,"離線測試");
  await fake.continueCheckout(testTrialEvent,state,"0900000000");
  const summary=await fake.continueCheckout(testTrialEvent,state,"離線測試門市");
  assert.equal(summary.title,"確認試喝申請");assert.match(summary.text,/NT\$60/);assert.doesNotMatch(summary.text,/龜鹿膏|1800/);
  assert.equal(receipts.beginWebhookEvent(testTrialEvent),true);
  const pending=fake.continueCheckout(testTrialEvent,state,"確認送出");
  assert.equal(receipts.beginWebhookEvent(testTrialEvent),false,"相同事件不得再次處理");
  const duplicate=await fake.continueCheckout({...testTrialEvent,webhookEventId:"OFFLINE_TRIAL_TWICE"},state,"確認送出");
  assert.match(duplicate.text,/請勿重複送出/);assert.equal(count,1);
  assert.equal(payload.cart.length,1);assert.equal(payload.cart[0].id,"guilu-drink-30-trial");
  assert.equal(payload.total,60);assert.equal(payload.orderType,"trial");assert.equal(payload.trialItem,undefined);
  resolveCRM({ok:true,orderId:payload.orderId});
  await pending;receipts.finishWebhookEvent(testTrialEvent,true);
  assert.equal(receipts.beginWebhookEvent(testTrialEvent),false,"完成後重送仍需拒絕");
  assert.equal(state.checkout,null);assert.equal(JSON.stringify(state.cart),retail,"收件確認後保留一般購買清單");
  const empty={cart:[],checkout:null};const fail=fakeTrialFlow(async()=>({ok:false,outcome:"unknown"}));
  fail.startTrialCheckout(empty,"shop");empty.checkout.step="confirm";
  await fail.continueCheckout(testTrialEvent,empty,"確認送出");
  assert.equal(empty.checkout.crmUncertain,true);assert.equal(empty.cart.length,0);
  const held=await fail.continueCheckout(testTrialEvent,empty,"取消");
  assert.match(held.text,/不需重新填寫或再次送出/);assert.equal(empty.checkout.crmUncertain,true);
  console.log("PASS trial cancel, successful ACK and webhook duplicates preserve retail cart and separate payload");
})().catch(error=>{console.error(error);process.exitCode=1;});

(async()=>{
 const cap={logs:[],pushes:[]};
 const env={CHANNEL_ACCESS_TOKEN:"OFFLINE_FAKE_TOKEN",OWNER_LINE_USER_ID:"U_PRIVATE_OWNER"};
 const runtime=fakeOwnerRuntime(env,cap);
 const evt=(text,id,kind="user")=>({type:"message",webhookEventId:id,message:{type:"text",text},source:{type:kind,userId:"U"+"8".repeat(32)}});
 for(const [n,q] of ["我要人工，試喝","想詢問購買方式、找客服","我想要真人客服，價格"].entries()){
   const e=evt(q,"OFFLINE_MIXED_"+n);
   runtime.inspectEvents({body:{events:[e,e]}});
   runtime.inspectEvents({body:{events:[{...e}]}});
 }
 assert.equal(cap.pushes.length,3,"one configured manager push per distinct original event");
 for(const p of cap.pushes){
   assert.equal(p.to,"U_PRIVATE_OWNER");
   assert.match(p.messages[0].text,/人工客服提醒[\s\S]*訊息：人工客服/);
   assert.doesNotMatch(p.messages[0].text,/試喝|購買方式|價格/);
 }
 for(const [i,q] of ["不用找客服","找客服是怎麼回事？","請不要下單","先不要訂購","試喝還沒領到","想詢問購買方式、不要找客服"].entries())
   runtime.inspectEvents({body:{events:[evt(q,"OFFLINE_NEG_"+i)]}});
 runtime.inspectEvents({body:{events:[evt("我要人工，試喝","OFFLINE_GROUP","group")]}});
 assert.equal(cap.pushes.length,3);
 runtime.inspectEvents({body:{events:[evt("人工客服","OFFLINE_LEGACY"),evt("客服｜訂單與配送","OFFLINE_CATEGORY")]}});
 assert.equal(cap.pushes.length,5);
 assert.match(cap.pushes[4].messages[0].text,/客服｜訂單與配送/);
 const unconfigured={logs:[],pushes:[]};
 fakeOwnerRuntime({CHANNEL_ACCESS_TOKEN:"OFFLINE_FAKE_TOKEN"},unconfigured).inspectEvents({body:{events:[evt("我要人工，試喝","OFFLINE_UNCONFIGURED")]}});
 assert.equal(unconfigured.pushes.length,0);
 await Promise.resolve();await Promise.resolve();
 console.log("PASS mixed original-event human alerts share exact handler recognition, configured owner only, deduplicated, redacted, negative/group/unconfigured blocked");
})().catch(e=>{console.error(e);process.exitCode=1});
