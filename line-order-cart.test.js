"use strict";

const assert = require("assert");
const { displayCart, expandCart, comboForItem, hasUnavailableCombo, productPrice } = require("./line-order-cart");

assert.strictEqual(productPrice({ price: 50, unit: "罐", offers: [{ qty: 11, total: 500, label: "買10送1" }] }, 11).total, 500);
assert.strictEqual(productPrice({ price: 200, unit: "包", offers: [{ qty: 11, total: 2000, label: "買10送1" }] }, 11).total, 2000);
assert.deepStrictEqual(
  productPrice({ price: 200, unit: "包", offers: [{ qty: 11, total: 2000, label: "買10送1" }] }, 12),
  { total: 2200, label: "買10送1×1＋單包×1" }
);

const legacy = { id: "combo-0", comboIndex: 0, name: "日常節奏組", qty: 2, total: 5600 };
const drink = { id: "guilu-drink-30", name: "龜鹿飲30cc玻璃罐", qty: 11, total: 600 };
assert.equal(comboForItem(legacy), null);
assert.equal(hasUnavailableCombo([legacy, drink]), true);
assert.equal(hasUnavailableCombo([drink]), false);
assert.deepEqual(expandCart([legacy, drink]).map(({productId,qty,subtotal}) => ({productId,qty,subtotal})),
  [{productId:"guilu-drink-30",qty:11,subtotal:600}]);
assert.match(displayCart([drink]), /600/);
console.log("PASS retired combo held; active cart product pricing preserved");


 // Run the actual state/navigation and quantity-dispatch slices. No webhook,
 // order submission, database or customer state is touched by this fixture.
 const source = require("node:fs").readFileSync(require.resolve("./server"), "utf8");
 const begin = source.indexOf("  const state = getState(event.source.userId);", source.indexOf("async function handleMessage(event)"));
 const end = source.indexOf('  if (text === "訂購與試喝")', begin);
 const qtyBegin = source.indexOf("  const customQtyStart = text.match(");
 const qtyEnd = source.indexOf("  const qtyMatch = text.match(", qtyBegin);
 assert.ok(begin >= 0 && end > begin && qtyBegin > end && qtyEnd > qtyBegin);
 const medicalPolicy=require("./medical-referral-policy");
 const ownerSource=require("node:fs").readFileSync(require.resolve("./line-owner-alert-runtime"),"utf8");
 const mixedHumanGuard=require("node:vm").runInNewContext(ownerSource.slice(ownerSource.indexOf("function isMixedHumanSupportRequest("),ownerSource.indexOf("// LINE may redeliver"))+"\nisMixedHumanSupportRequest");
 const dispatch = new Function("getState","getProduct","event","text","orderUnit","reply","choiceCard","textMsg","mainQuick","isEmergencyHealthQuestion","isFoodAdverseQuestion","isFoodQualityQuestion","sourceAttribution","incomingText","ownerAlert",
   source.slice(source.indexOf("function shortProductFollowup("),source.indexOf("async function handleMessage(event)")) + source.slice(begin,end) + source.slice(qtyBegin,qtyEnd) + "return text;");
 function run(state, text, product={id:"fixture-old",price:100}){
   return dispatch(()=>state,()=>product,{source:{userId:"fixture"},replyToken:"offline"},text,()=>"件",
     (_token,body)=>body,()=>({prompt:true}),()=>({}),()=>[],medicalPolicy.isEmergencyHealthQuestion,medicalPolicy.isFoodAdverseQuestion,medicalPolicy.isFoodQualityQuestion,{isCheckoutWebsitePrefill:()=>false},text,{isMixedHumanSupportRequest:mixedHumanGuard});
 }
 for (const nav of ["看產品","查看產品","看商品","產品","購物車","查看購物車","購買清單","查看購買清單",
   "訂購與試喝","商家合作","幫我推薦","搭配組合","怎麼使用","常見問題","FAQ｜配送","問答｜試喝",
   "我要人工客服","官方客服留言","選擇數量｜fixture-new"]) {
   const state={consumerCustomQuantityId:"fixture-old",cart:[{id:"existing",qty:1}]};
   const originalCart=structuredClone(state.cart);
   assert.equal(run(state,nav),nav);
   assert.equal(state.consumerCustomQuantityId,undefined,nav);
   assert.equal(run(state,"12"),"12",nav+" must not add stale product");
   assert.deepEqual(state.cart,originalCart);
 }
 const state={consumerCustomQuantityId:"fixture-old",cart:[]};
 assert.deepEqual(run(state,"不確定"),{prompt:true});
 assert.equal(state.consumerCustomQuantityId,"fixture-old");
 assert.equal(run(state,"12"),"加入購物車｜fixture-old｜12");
 assert.equal(state.consumerCustomQuantityId,undefined);
 const quote={consumerCustomQuantityId:"fixture-old",cart:[]};
 assert.equal(run(quote,"12",{id:"fixture-old",quoteOnly:true}),"詢價數量｜fixture-old｜12");
 assert.deepEqual(quote.cart,[]);
 console.log("PASS explicit menu navigation clears only unfinished quantity; numeric input cannot add stale product");
