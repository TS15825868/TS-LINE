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
