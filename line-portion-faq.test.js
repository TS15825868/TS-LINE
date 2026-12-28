"use strict";
const assert=require("node:assert/strict");
const {matchApprovedFaq}=require("./line-approved-faq-runtime");
for(const [q,id,fragment] of [["龜鹿膏可以吃多久","gao-use","玻璃小彈珠"],["30cc喝多久","portion-drink-30","11次"],["180cc分兩次喝","portion-drink-180","儘速飲用完畢"],["180cc喝多久","portion-drink-180","可喝11天"],["鹿茸粉用量","portion-powder","每份3g、每罐25份"],["二珍寶吃幾次","portion-partner","原廠64塊裝"],["四珍寶怎麼泡","portion-partner","原廠外盒"],["第一次可以少量嗎","portion-general","少量"]]){const result=matchApprovedFaq(q);assert.equal(result?.id,id,q);assert.ok(result.text.includes(fragment),q);}
assert.equal(matchApprovedFaq("180cc隔夜怎麼喝"),null);assert.equal(matchApprovedFaq("龜鹿膏不舒服吃幾次"),null);assert.equal(matchApprovedFaq("龜鹿膏疾病吃幾次"),null);assert.equal(matchApprovedFaq("180cc多久出貨")?.id,"drink-shipping");
for (const q of ["二珍寶吃幾次", "四珍寶怎麼泡"]) {
  const {text} = matchApprovedFaq(q);
  assert.match(text, /原廠外盒標示/);
  assert.doesNotMatch(text, /64\s*[次天]|每天使用|每次使用/);
}
const comparison=matchApprovedFaq("30cc跟180cc差在哪？");
assert.equal(comparison?.id,"drink-30-vs-180");
assert.match(comparison.text,/30cc為小玻璃罐、裸罐無貼紙，每日 1–2 罐/);
assert.match(comparison.text,/180cc為鋁袋，每日一包，開封後請儘速飲用完畢/);
assert.match(comparison.text,/5～7個工作天/);
// The comparison and portion paths must never imply extra servings, splitting, or overnight use.
const conflictingUse=/22次|分(?:成|為)?\s*(?:[兩二2２]\s*次|次飲用|次喝|[兩二]回)|分開喝|隔天|隔夜|過夜/;
assert.doesNotMatch(comparison.text,conflictingUse);
const a180=matchApprovedFaq("180cc分兩次喝").text;
assert.doesNotMatch(a180,conflictingUse);
assert.match(a180,/選購11包/);
assert.doesNotMatch(a180,/22次|分兩次|隔天|隔夜/);
assert.match(matchApprovedFaq("30cc喝多久").text,/選購11罐.*5整天，另剩1罐/);
assert.match(matchApprovedFaq("鹿茸粉用量").text,/不是每次建議用量/);
const productRows=(source)=>Array.isArray(source.products)?source.products:Object.values(source.products);
for(const file of ["./line-sales-master.json","./assets/data/official-products.json","./data.json"]){
  const rows=productRows(require(file));
  const drink=rows.find(p=>p.name==="龜鹿飲180cc鋁袋");
  const powder=rows.find(p=>p.name==="鹿茸粉");
  assert.match(drink.usage.join(" "),/選購11包，以每天1包換算可喝11天/,file);
  assert.doesNotMatch(drink.usage.join(" "),/22次|分兩次/,file);
  assert.match(powder.usage.join(" "),/每份3g、每罐25份；非建議每次用量/,file);
}
for(const q of ["沖泡水量會影響濃淡嗎","食補沖泡水量怎麼調整","養生茶水量怎麼調整"]){
  const a=matchApprovedFaq(q);assert.equal(a?.id,"portion-general",q);assert.match(a.text,/較清淡/);
}
for(const [q,id] of [["30cc可以喝幾天","portion-drink-30"],["180cc選購11包一天一包喝幾天","portion-drink-180"],["180cc需要多久才出貨","drink-shipping"],["30cc冷藏配送要幾天才出貨","drink-shipping"],["180cc打開後直接喝嗎","drink-direct-use"],["180cc明天怎麼喝","portion-drink-180"]])assert.equal(matchApprovedFaq(q)?.id,id,q);
for(const q of ["30cc開罐後可以放幾天","180cc冷藏可以放幾天","180cc放幾天還能喝","180cc開袋後幾小時可以喝","180cc冷藏2天後加熱喝嗎","180cc開封後室溫可放多久","30cc開罐後放了兩天還可以喝嗎","180cc冷藏留到明天","180cc冷藏留到明天怎麼喝","180cc開封放一晚怎麼喝","180cc開罐後放了1晚能不能直接喝","180cc過夜直接喝嗎","龜鹿膏吃多久有效","鹿茸粉過敏怎麼泡","四珍寶兒童吃幾次","180cc隔天喝","30cc保存多久","龜鹿膏跟鹿茸粉怎麼泡"])assert.equal(matchApprovedFaq(q),null,q);
console.log("PASS portion FAQ, storage routing and safety boundaries");
for (const [input,id] of [["仙加味商品是自己做的嗎","self-manufacturing"],["仙加味會有新品嗎","future-products"],["產品包裝會變嗎？","package-changes"],["仙加味官方資料來源","official-source"]])
  assert.equal(matchApprovedFaq(input)?.id,id);
for (const input of ["仙加味商品是自己做的嗎，不舒服可以吃嗎","仙加味會有新品嗎價格","產品包裝會變嗎？退款"])
  assert.equal(matchApprovedFaq(input),null,input);
