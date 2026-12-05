"use strict";
const assert=require("node:assert/strict");
const {matchApprovedFaq}=require("./line-approved-faq-runtime");
for(const [q,id,fragment] of [["龜鹿膏怎麼泡","gao-use","玻璃小彈珠"],["30cc可以喝幾天","drink30-use-duration","11天"],["180cc能分兩次喝嗎","drink180-use-duration","當日分兩次"],["鹿茸粉可以用多久","powder-use-duration","沒有已確認的固定每次克數"],["二珍寶可以吃多久","partner-use-duration","64次"],["四珍寶可以吃幾次","partner-use-duration","非建議"],["沖泡水量會影響濃淡嗎","food-taste-portion","較清淡"]]){const a=matchApprovedFaq(q);assert.equal(a?.id,id,q);assert.ok(a.text.includes(fragment),q);}
for(const q of ["龜鹿膏不舒服一天幾次","孕婦吃四珍寶幾次","180cc隔天喝","30cc保存多久","龜鹿膏吃多久有效","龜鹿膏跟鹿茸粉怎麼泡"])assert.equal(matchApprovedFaq(q),null,q);
assert.equal(matchApprovedFaq("30cc多久出貨")?.id,"drink-shipping");
assert.equal(matchApprovedFaq("30cc與180cc比較")?.id,"drink-30-vs-180");
console.log("PASS food portion, frequency, dilution and safety boundaries");
