"use strict";

const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { applyMaster, getCurrentAuthority, getPhotoAuthority } = require("./product-sales-master");

const rawText = fs.readFileSync(path.join(__dirname, "data.json"), "utf8");
const data = applyMaster(JSON.parse(rawText));
const currentAuthority = getCurrentAuthority();
const photoAuthority = getPhotoAuthority();
const officialById = Object.fromEntries((currentAuthority.products || []).map((product) => [product.id, product]));
const visibleIds = Array.isArray(currentAuthority.websitePublicProductIds) ? currentAuthority.websitePublicProductIds : [];
const qixuanId = "qixuan-guilu-drink-powder";

assert.equal(currentAuthority.authority, "user-confirmed-current");
assert.ok(visibleIds.length > 0, "目前公開產品清單不得為空");
assert.deepEqual(currentAuthority.knowledgeProductIds, visibleIds, "LINE可見文字／AI產品知識必須與最新公開產品清單一致");
assert.ok(String(photoAuthority?.version || "").trim(), "目前正式圖片權威必須具有版本識別；不得鎖死舊版本名稱");
assert.ok(!/products-v2/i.test(String(photoAuthority?.version || "")));
assert.equal(Object.keys(photoAuthority?.products || {}).length, visibleIds.length, "目前核准正式實物圖數量必須與最新公開產品清單一致");

for (const [id, identityUrl] of Object.entries(photoAuthority.products || {})) {
  const value = String(identityUrl || "");
  if (id === "luerong-fen") assert.equal(value, "https://ts15825868.github.io/xianjiawei/images/catalog-clean-studio-v20261016-v5/luerong-fen-closed-detail.webp", "鹿茸粉僅能使用已完整解碼的真實罐照");
  else assert.ok(value.includes("/images/products-v3/"), `${id}產品身份參考不得離開products-v3`);
  assert.ok(!value.includes("/images/products-v2/"), `${id}產品身份參考不得回退products-v2`);
}

assert.deepEqual(data.products.map((product) => product.id), visibleIds, "LINE顧客產品卡必須與最新公開產品清單一致");
for (const product of data.products) {
  const official = officialById[product.id];
  assert.ok(official, `${product.id} 缺少目前正式產品權威`);
  assert.equal(product.name, official.name);
  assert.equal(product.specification, official.specification);
  assert.equal(product.size, official.specification);
  assert.equal(product.spec, official.specification);
  assert.equal(product.image, official.approvedProductImage, `${product.id}產品主圖必須使用目前正式顧客產品圖`);
  assert.equal(product.imageUrl, official.approvedProductImage);
  assert.equal(product.image_url, official.approvedProductImage);
  assert.equal(product.dmImage, official.approvedDm, `${product.id}詳細DM必須與產品主圖分離`);
  assert.equal(product.officialOriginalImage, photoAuthority.products[product.id], `${product.id} products-v3只作身份原圖`);
  assert.notEqual(product.image, product.dmImage, `${product.id}產品主圖不得等於詳細DM`);
  assert.ok(String(product.physicalScalePolicy || "").trim(), `${product.id}缺少產品尺寸／比例規則`);
}

const qixuan = officialById[qixuanId];
if (!visibleIds.includes(qixuanId)) {
  assert.ok(qixuan, "柒玄茶資料必須保留供日後重新啟用");
  assert.equal(qixuan.name, "柒玄茶・龜鹿調飲粉");
  assert.equal(qixuan.specification, "2g／小包；20g／包（10小包）");
  assert.equal(qixuan.mediaStatus, "formal-product-image-pending");
  assert.equal(qixuan.temporarilyHidden, true);
  assert.equal(qixuan.lineKnowledgeVisible, false);
  assert.equal(qixuan.publicVisible, false);
  assert.ok(!currentAuthority.knowledgeProductIds.includes(qixuanId));
  assert.ok(!photoAuthority.products?.[qixuanId], "隱藏且尚未核准正式實物圖時不得建立假圖片權威");
}

const byId = Object.fromEntries(data.products.map((product) => [product.id, product]));
assert.equal(byId["guilu-gao"].usage?.[0], "食用時間可依個人使用習慣與作息時間安排");
assert.ok(!(byId["guilu-gao"].usage || []).some((line) => /一天一次一小匙|早晚各一小匙|每日早上及下午各一小匙/.test(String(line))));
assert.match(String(byId["guilu-drink-30"].usage?.[0] || ""), /每日\s*1[～–-]2\s*罐/, "30cc 用量應符合新版正式資料，不因等價連字號格式而誤判");
assert.ok(byId["guilu-drink-30"].usage?.includes("可依個人需求調整"));
assert.equal(byId["guilu-drink-180"].usage?.[0], "每日一包");
assert.equal(byId["guilu-drink-30"].name, "龜鹿飲30cc玻璃罐");
assert.equal(byId["guilu-drink-30"].specification, "30cc／罐（小玻璃罐）");
assert.ok(!byId["guilu-drink-30"].aliases.some((alias) => /瓶/.test(String(alias))));
assert.match(byId["guilu-drink-30"].physicalScalePolicy, /Ø42.*H51|小玻璃裸罐/i);
// LINE 已核准末端售價應由銷售母資料提供，不得被舊「一律隱價」守門員清除。
const salesMaster = require("./line-sales-master.json");
for (const id of visibleIds) {
  const sales = salesMaster.products?.[id];
  const approved = sales?.quoteOnly === false && Number(sales?.price) > 0;
  assert.equal(byId[id].quoteOnly, !approved, `${id} LINE 末端售價公開狀態`);
  if (approved) assert.equal(byId[id].price, Number(sales.price), `${id} LINE 末端售價應與銷售母資料一致`);
  else assert.equal(byId[id].price, undefined, `${id} 未核准售價不得公開`);
}
assert.deepEqual(byId["guilu-drink-30"].offers, salesMaster.products["guilu-drink-30"].offers || [], "優惠方案應與當前正式銷售母本一致");
assert.match(byId["guilu-drink-180"].physicalScalePolicy, /0\.60.*0\.68|狹長直立鋁袋/i);
assert.deepEqual(byId["guilu-drink-180"].offers, salesMaster.products["guilu-drink-180"].offers || [], "優惠方案應與當前正式銷售母本一致");
for (const id of ["guilu-tangkuai", "guilu-jiao"]) {
  assert.ok(!visibleIds.includes(id), `${id}目前暫緩對外，不得回流公開產品卡`);
  assert.ok(!byId[id], `${id}不得顯示在LINE顧客產品卡`);
}
assert.equal(byId["luerong-fen"].specification, "75g／罐");
assert.equal(data.runtime.knowledgeProductCount, visibleIds.length);
assert.equal(data.runtime.approvedMediaProductCount, visibleIds.length);
assert.equal(data.runtime.productMainImageSource, "current-user-confirmed-product-images");
assert.equal(data.runtime.detailedDmSource, "separate-corrected-dm");
assert.equal(data.runtime.productIdentityReference, "products-v3-user-approved-originals");
assert.equal(data.runtime.productsV2Use, "legacy-reference-only");

console.log(`PASS：LINE OA ${visibleIds.length} 項可見產品知識與最新正式圖片權威一致；暫緩產品保留內部資料、不回流公開。`);
