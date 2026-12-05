"use strict";
const assert=require("node:assert/strict");
const {matchApprovedFaq}=require("./line-approved-faq-runtime");
for(const [q,id,fragment] of [["龜鹿膏可以吃多久","gao-use","玻璃小彈珠"],["30cc喝多久","portion-drink-30","11次"],["180cc分兩次喝","portion-drink-180","22次"],["鹿茸粉用量","portion-powder","75g"],["二珍寶吃幾次","portion-partner","64次"],["四珍寶怎麼泡","portion-partner","原廠外盒"],["第一次可以少量嗎","portion-general","少量"]]){const result=matchApprovedFaq(q);assert.equal(result?.id,id,q);assert.ok(result.text.includes(fragment),q);}
assert.equal(matchApprovedFaq("180cc隔夜怎麼喝"),null);assert.equal(matchApprovedFaq("龜鹿膏不舒服吃幾次"),null);assert.equal(matchApprovedFaq("龜鹿膏疾病吃幾次"),null);assert.equal(matchApprovedFaq("180cc多久出貨")?.id,"drink-shipping");
console.log("PASS portion FAQ and safety boundaries");
