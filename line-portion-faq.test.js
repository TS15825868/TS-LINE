"use strict";
const assert=require("node:assert/strict");
const {matchApprovedFaq}=require("./line-approved-faq-runtime");
for(const [q,id,fragment] of [["龜鹿膏可以吃多久","gao-use","玻璃小彈珠"],["30cc喝多久","portion-drink-30","11次"],["180cc分兩次喝","portion-drink-180","22次"],["鹿茸粉用量","portion-powder","75g"],["二珍寶吃幾次","portion-partner","64次"],["四珍寶怎麼泡","portion-partner","原廠外盒"],["第一次可以少量嗎","portion-general","少量"]]){const result=matchApprovedFaq(q);assert.equal(result?.id,id,q);assert.ok(result.text.includes(fragment),q);}
assert.equal(matchApprovedFaq("180cc隔夜怎麼喝"),null);assert.equal(matchApprovedFaq("龜鹿膏不舒服吃幾次"),null);assert.equal(matchApprovedFaq("龜鹿膏疾病吃幾次"),null);assert.equal(matchApprovedFaq("180cc多久出貨")?.id,"drink-shipping");
console.log("PASS portion FAQ and safety boundaries");

for(const q of ["沖泡水量會影響濃淡嗎","食補沖泡水量怎麼調整","養生茶水量怎麼調整"]) {const a=matchApprovedFaq(q);assert.equal(a?.id,"portion-general",q);assert.match(a.text,/較清淡/);}
assert.equal(matchApprovedFaq("30cc可以喝幾天")?.id,"portion-drink-30");
for(const q of ["龜鹿膏吃多久有效","鹿茸粉過敏怎麼泡","四珍寶兒童吃幾次","180cc隔天喝","30cc保存多久","龜鹿膏跟鹿茸粉怎麼泡"])assert.equal(matchApprovedFaq(q),null,q);
