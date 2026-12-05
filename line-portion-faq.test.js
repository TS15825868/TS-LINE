"use strict";
const assert=require("node:assert/strict");
const {matchApprovedFaq}=require("./line-approved-faq-runtime");
for(const [q,id,fragment] of [["龜鹿膏可以吃多久","gao-use","玻璃小彈珠"],["30cc喝多久","portion-drink-30","11次"],["180cc分兩次喝","portion-drink-180","儘速飲用完畢"],["180cc喝多久","portion-drink-180","可喝11天"],["鹿茸粉用量","portion-powder","每份3g、每罐25份"],["二珍寶吃幾次","portion-partner","64次"],["四珍寶怎麼泡","portion-partner","原廠外盒"],["第一次可以少量嗎","portion-general","少量"]]){const result=matchApprovedFaq(q);assert.equal(result?.id,id,q);assert.ok(result.text.includes(fragment),q);}
assert.equal(matchApprovedFaq("180cc隔夜怎麼喝"),null);assert.equal(matchApprovedFaq("龜鹿膏不舒服吃幾次"),null);assert.equal(matchApprovedFaq("龜鹿膏疾病吃幾次"),null);assert.equal(matchApprovedFaq("180cc多久出貨")?.id,"drink-shipping");
const a180=matchApprovedFaq("180cc分兩次喝").text;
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
console.log("PASS portion FAQ and safety boundaries");
