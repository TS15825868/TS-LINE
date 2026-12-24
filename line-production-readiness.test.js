"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { applyMaster, getCurrentAuthority, getPhotoAuthority } = require("./product-sales-master");
const rich = require("./line-rich-menu-sync");
const visual = require("./line-recording-ui-fix");
const safety = require("./line-image-safety");
const formal = require("./formal-media-authority-v20260810.json");

const read = (file) => fs.readFileSync(path.join(__dirname, file), "utf8");
const data = applyMaster(JSON.parse(read("data.json")));
const authority = getCurrentAuthority();
const photoAuthority = getPhotoAuthority();
const aiAnswers = JSON.parse(read("config/ai-commerce-answers.json"));
const serverSource = read("server.js");
const syncSource = read("tools/sync_sales_master_current.js");
const safetySource = read("line-image-safety.js");
const richSource = read("line-rich-menu-sync.js");
const richArtwork = rich.readArtwork();
const packageJson = JSON.parse(read("package.json"));
const must = (ok, msg) => { if (!ok) throw new Error(msg); };

const visibleIds = Array.isArray(authority.websitePublicProductIds) ? authority.websitePublicProductIds : [];
const requiredCurrentIds = ["guilu-gao","guilu-drink-30","guilu-drink-180","luerong-fen"];
const qixuanId = "qixuan-guilu-drink-powder";

assert.equal(authority.authority, "user-confirmed-current");
assert.ok(visibleIds.length > 0, "目前公開產品清單不得為空");
for (const id of requiredCurrentIds) assert.ok(visibleIds.includes(id), `目前核心公開產品缺失：${id}`);
for (const id of ["guilu-tangkuai", "guilu-jiao"]) assert.ok(!visibleIds.includes(id), `目前暫緩產品不得回流：${id}`);
assert.deepEqual(authority.knowledgeProductIds, visibleIds, "LINE可見文字知識必須與最新公開產品清單一致");
assert.deepEqual(authority.approvedMediaProductIds, visibleIds, "核准媒體產品必須與最新公開產品清單一致");
assert.deepEqual(data.products.map((p) => p.id), visibleIds, "LINE產品卡必須與最新公開產品清單一致");
assert.equal(data.runtime?.knowledgeProductCount, visibleIds.length, "LINE runtime 可見知識數量未跟最新公開產品清單同步");
assert.equal(data.runtime?.approvedMediaProductCount, visibleIds.length);

const official = Object.fromEntries((authority.products || []).map((p) => [p.id, p]));
const byId = Object.fromEntries((data.products || []).map((p) => [p.id, p]));
const qixuan = official[qixuanId];
if (!visibleIds.includes(qixuanId)) {
  assert.ok((authority.temporarilyHiddenProductIds || []).includes(qixuanId), "柒玄茶必須維持暫時隱藏");
  assert.equal(qixuan?.name, "柒玄茶・龜鹿調飲粉");
  assert.equal(qixuan?.websiteVisible, false);
  assert.equal(qixuan?.lineKnowledgeVisible, false);
  assert.equal(qixuan?.publicVisible, false);
  assert.equal(qixuan?.temporarilyHidden, true);
  assert.equal(qixuan?.displayMode, "hidden-until-user-reactivates");
  assert.ok(!authority.knowledgeProductIds.includes(qixuanId));
  assert.ok(!photoAuthority.products?.[qixuanId], "柒玄茶隱藏期間不得建立產品圖權威");
  assert.ok(!String(qixuan?.approvedProductImage || "").trim());
  assert.ok(!String(qixuan?.approvedDm || "").trim());
  assert.ok(!Array.isArray(qixuan?.ingredients), "未確認公開成分前不得自行建立柒玄茶成分");
}

assert.ok(Array.isArray(aiAnswers.answers) && aiAnswers.answers.length > 0, "LINE AI公開答案權威缺失");
const allProductsAnswer = aiAnswers.answers.find((item) => item.id === "all-products");
if (allProductsAnswer) {
  for (const id of visibleIds) assert.ok(String(allProductsAnswer.answer || "").includes(String(official[id]?.name || "")), `LINE AI產品總覽缺少目前公開產品：${id}`);
}
for (const id of ["difference-gao-drink", "drink-30-vs-180"]) assert.ok(aiAnswers.answers.some((item) => item.id === id && String(item.answer || "").trim()), `LINE AI缺少目前產品比較回答：${id}`);
for (const answer of aiAnswers.answers) {
  assert.ok(!/柒玄茶|龜鹿湯塊|龜鹿膠/.test(String(answer.answer || "")), `${answer.id} 公開回答不得曝光暫緩產品`);
}
assert.ok((aiAnswers.rules || []).some((rule) => String(rule).includes("柒玄茶") && String(rule).includes("暫時隱藏")), "LINE AI內部規則必須保留柒玄茶隱藏政策");

const specs = {
  "guilu-gao":"100g／罐",
  "guilu-drink-30":"30cc／罐（小玻璃罐）",
  "guilu-drink-180":"180cc／包（鋁袋）",
  "guilu-tangkuai":"75g／盒｜8塊裝",
  "guilu-jiao":"600g （1斤）／盒｜32塊裝",
  "luerong-fen":"75g／罐"
};
for (const id of visibleIds) {
  assert.ok(official[id], `${id} 缺少目前正式產品權威`);
  assert.ok(byId[id], `${id} 缺少LINE runtime產品資料`);
  assert.deepEqual(byId[id]?.ingredients, official[id]?.ingredients, `${id}成分順序`);
  assert.equal(byId[id]?.image, official[id]?.approvedProductImage, `${id}產品主圖`);
  assert.equal(byId[id]?.dmImage, official[id]?.approvedDm, `${id}詳細DM`);
  assert.equal(byId[id]?.officialOriginalImage, photoAuthority.products?.[id], `${id}products-v3身份原圖`);
  assert.notEqual(byId[id]?.image, byId[id]?.dmImage, `${id}產品圖與DM不得混用`);
  must(String(byId[id]?.physicalScalePolicy || "").trim(), `${id}缺少產品比例政策`);
}
for (const id of requiredCurrentIds) {
  assert.equal(official[id]?.specification, specs[id], `${id} authority規格`);
  assert.equal(byId[id]?.specification, specs[id], `${id} runtime規格`);
  // 官網公開資料不含售價，但 LINE 商品卡可顯示銷售母資料核准的末端售價。
  const sales = require("./line-sales-master.json").products?.[id];
  const approved = sales?.quoteOnly === false && Number(sales?.price) > 0;
  assert.equal(byId[id]?.quoteOnly, !approved, `${id} LINE 詢價政策`);
  assert.equal(byId[id]?.price, approved ? Number(sales.price) : undefined, `${id} LINE 末端售價`);
}

assert.match(String(byId["guilu-drink-30"].usage?.[0] || ""), /^每日\s*1[～–-]2\s*罐(?:，可依個人需求調整)?$/, "30cc 正式用量應包含新版彈性說明");
assert.ok(byId["guilu-drink-30"].usage?.includes("可依個人需求調整"), "30cc須保留可依個人需求調整");
must(!/玻璃瓶|30cc／瓶|瓶裝|開瓶/.test(JSON.stringify(byId["guilu-drink-30"])), "30cc不得回退瓶型舊稱");
assert.equal(byId["guilu-drink-180"].usage?.[0], "每日一包");
assert.equal(byId["guilu-drink-30"].productionLeadTime, "5～7個工作天");
assert.equal(byId["guilu-drink-180"].productionLeadTime, "5～7個工作天");
for (const id of requiredCurrentIds.filter((id) => !id.startsWith("guilu-drink-"))) {
  assert.equal(byId[id].productionLeadTime, null, `${id}不得套用龜鹿飲交期`);
  assert.equal(byId[id].readyStock, true, `${id}必須維持備貨商品`);
}
// Compare the runtime to the latest approved master, not a retired empty promotion list.
const currentSales = require("./line-sales-master.json");
const currentFaq = require("./data/approved-sales-faq-20261018.json");
for (const id of requiredCurrentIds) {
  const sale = currentSales.products[id];
  if (sale?.quoteOnly === false && Number(sale.price)>0) {
    assert.equal(byId[id].price, Number(sale.price), id + " runtime sale price");
    assert.equal(byId[id].originalPrice, sale.originalPrice ?? undefined, id + " original price");
    assert.deepEqual(byId[id].offers, sale.offers || [], id + " current approved offers");
    assert.equal(currentFaq.confirmedStandardRetailTWD[id], sale.price, id + " FAQ sale price");
    assert.deepEqual(currentFaq.confirmedOffers[id], sale.offers || [], id + " FAQ offers");
  }
}
assert.equal(currentFaq.version,currentSales.version,"FAQ必須隨已核准銷售母本更新");

const trial = data.trialCampaign || {};
assert.equal(trial.contents, "30cc小玻璃罐×3罐");
assert.equal(Number(trial.productFee), 0);
assert.deepEqual((trial.shippingOptions || []).map((o)=>[o.id,Number(o.fee)]), [["store",60],["home",100]]);
assert.match(String(trial.fulfillmentRule || trial.leadTime || ""), /5～7/);
assert.ok(String(authority.trialPosterAuthority?.currentDisplay || "").includes("trial-poster-small-boss-official-v20260814.jpg"));
assert.equal(authority.trialPosterAuthority?.doNotRegenerate, true);

assert.equal(Object.keys(photoAuthority.products || {}).length, visibleIds.length);
for (const [id, url] of Object.entries(photoAuthority.products || {})) must(id === "luerong-fen" ? url === "https://ts15825868.github.io/xianjiawei/images/catalog-clean-studio-v20261016-v5/luerong-fen-closed-detail.webp" : String(url).includes("/images/products-v3/"), "正式產品身份原圖權威錯誤");
assert.equal(formal.approval_batch, "20260814-product-modal-media-v3");
for (const [name,url] of Object.entries(formal.source_product_dm || {})) assert.ok(String(url).includes("/images/dm-final/"), `${name}正式DM來源必須是dm-final`);
for (const route of ["formal-product/:id.jpg","formal-dm/:id.jpg","formal-trial/trial.jpg"]) must(safetySource.includes(route), `缺少LINE正式媒體route：${route}`);
assert.equal(safety.normalizeProductPhotos(JSON.parse(read("data.json"))).runtime.productMainImageSource, "current-approved-product-image-line-compatible-jpeg");

for (const [id,item] of Object.entries(visual.PRODUCTS || {})) {
  assert.match(String(item.image || ""), new RegExp(`/assets/formal-product/${id}\\.jpg\\?v=`));
  if (visibleIds.includes(id)) assert.equal(item.original, photoAuthority.products[id], `${id}必須使用最新正式身份原圖`);
  else assert.equal(String(item.original || ""), "", `${id}暫緩產品不得重建公開原圖`);
}
assert.match(visual.TRIAL_IMAGE, /\/assets\/formal-trial\/trial\.jpg\?v=/);

assert.equal(rich.SINGLE_IMAGE_ONLY, true);
assert.equal(rich.RUNTIME_COMPOSITE_FORBIDDEN, true);
assert.equal(rich.LEGACY_BASE_TEMPLATE_FORBIDDEN, true);
assert.ok(!richSource.includes(".composite("));
assert.ok(!/<image\b/i.test(richArtwork));
assert.ok(!/<text\b/i.test(richArtwork));
const menu = rich.menuDefinition();
assert.equal(menu.areas.length, 6);
assert.deepEqual(menu.areas.map((a)=>a.action.text), ["看產品","查看購買清單","幫我推薦","搭配組合","怎麼使用","直接下單"]);

for (const token of ["申請試喝","價格方案","搭配組合","怎麼使用","幫我推薦","查看購買清單","直接下單","我要人工客服"]) must(serverSource.includes(token), `LINE功能入口缺失：${token}`);
assert.ok(syncSource.includes("public-product-master.json"));
assert.ok(syncSource.includes("QIXUAN_HIDDEN"), "同步程式必須保留柒玄茶隱藏規則");
assert.ok(syncSource.includes("knowledgeProductCount:products.length"), "同步程式可見知識數量必須跟目前公開產品清單動態同步");
assert.ok(!syncSource.includes("knowledgeProductCount:6"), "同步程式不得用固定六項鎖死未來公開產品");
assert.ok(!syncSource.includes("LINE 7 text knowledge products"), "同步程式不得保留舊7項成功訊息");
assert.equal(packageJson.main, "server.js");
const startCommand = String(packageJson.scripts.start || "");
const requiredStartParts = [
  "node",
  "-r ./product-sales-master.js",
  "-r ./line-app-bootstrap.js",
  "-r ./brand-content-runtime.js",
  "-r ./line-source-attribution.js",
  "server.js",
];
let previousIndex = -1;
for (const part of requiredStartParts) {
  const currentIndex = startCommand.indexOf(part);
  assert.ok(currentIndex > previousIndex, `LINE啟動指令缺少或順序錯誤：${part}`);
  previousIndex = currentIndex;
}
assert.ok(packageJson.scripts.prestart.includes("sync_sales_master_current.js --write"));

for (const retired of [".github/workflows/line-closeout-status-once.yml",".github/workflows/one-time-update-drink-pricing-20260806.yml",".github/workflows/sync-formal-line-media.yml",".github/workflows/sync-social-content-v20260817.yml","tools/sync-formal-line-media.py"]) {
  assert.equal(fs.existsSync(path.join(__dirname,retired)), false, `退役同步仍存在：${retired}`);
}

console.log(`PASS：LINE OA readiness依 ${authority.version} 驗收；${visibleIds.length} 項公開產品與目前母資料一致，暫緩產品維持內部資料。`);
