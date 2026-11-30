"use strict";

const fs = require("fs");
const path = require("path");

const originalReadFileSync = fs.readFileSync.bind(fs);
const masterPath = path.join(__dirname, "line-sales-master.json");
const currentAuthorityPath = path.join(__dirname, "assets/data/official-products.json");
const photoAuthorityPath = path.join(__dirname, "line-product-photo-authority.json");
let master = null;
let currentAuthority = null;
let photoAuthority = null;

const SALES_OVERRIDE_FIELDS = Object.freeze([
  "name", "displayName", "specification", "size", "spec", "unit",
  "description", "ingredients", "usage", "storage", "fit", "purposeDirection", "aliases",
  "price", "originalPrice", "offers", "priceText", "originalPriceText",
  "priceLabel", "quoteOnly",
  "fulfillmentType", "fulfillmentNotice", "productionLeadTime", "readyStock",
  "image", "imageUrl", "image_url", "dmImage", "officialOriginalImage", "imagePolicy", "physicalScalePolicy",
]);

const FORMAL_PRODUCT_COPY = Object.freeze({});
const CURRENT_30_USAGE = "每日 1–2 罐";

const RETIRED_COPY_REPLACEMENTS = Object.freeze([
  [/每日早上及下午各一小匙/g, "食用時間可依個人使用習慣與作息時間安排"],
  [/建議白天飲用/g, "飲用時間可依個人使用習慣與作息時間安排"],
  [/每日\s*1\s*[-～–至]\s*2\s*罐/g, CURRENT_30_USAGE],
  [/每日\s*1\s*罐/g, CURRENT_30_USAGE],
  [/一天一次一小匙/g, "可依個人使用習慣與作息時間安排"],
  [/早晚各一小匙/g, "可依個人使用習慣與作息時間安排"],
  [/75g深藍盒、8塊裝、每塊約9\.375g/g, "75g深藍盒、8塊裝"],
  [/75g\s*（?2兩）?／盒｜8塊裝/g, "75g／盒｜8塊裝"],
  [/600g （1斤）／盒｜32塊裝｜每塊約18\.75g/g, "600g （1斤）／盒｜32塊裝"],
  [/600g一斤淡紫盒/g, "600g （1斤）淡紫盒"],
  [/一斤大規格/g, "600g （1斤）大規格"],
]);

function sanitizeCurrentCopy(value) {
  if (Array.isArray(value)) return value.map(sanitizeCurrentCopy);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeCurrentCopy(item)]));
  }
  if (typeof value !== "string") return value;
  return RETIRED_COPY_REPLACEMENTS.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value);
}

function getMaster() {
  if (master) return master;
  master = JSON.parse(originalReadFileSync(masterPath, "utf8"));
  return master;
}

function getCurrentAuthority() {
  if (currentAuthority) return currentAuthority;
  currentAuthority = JSON.parse(originalReadFileSync(currentAuthorityPath, "utf8"));
  return currentAuthority;
}

function getPhotoAuthority() {
  if (photoAuthority) return photoAuthority;
  photoAuthority = JSON.parse(originalReadFileSync(photoAuthorityPath, "utf8"));
  return photoAuthority;
}

function rootCombos(comboOffers = []) {
  return comboOffers.map((combo) => ({
    id: combo.id,
    name: combo.name,
    aliases: combo.aliases || [],
    items: combo.items || [],
    gift: combo.gift || "",
    desc: combo.desc || "",
    unit: combo.unit || "組",
    products: combo.products || [],
    quantityOptions: combo.quantityOptions || [1, 2, 3, 5],
    priceNote: "實際組合金額由正式產品售價計算；活動與通路條件請洽客服確認。",
  }));
}

function normalizeProductOffers(product, override = {}) {
  // Only the current approved sales master can authorize a promotion.
  // Never fall back to an older catalog or silently rewrite a confirmed label/quantity.
  const raw = Array.isArray(override.offers) ? override.offers : [];
  const price = Number(override.price ?? 0);
  const offers = [];
  const promotionTexts = [];
  for (const entry of raw) {
    if (entry && typeof entry === "object") {
      const qty = Number(entry.qty), total = Number(entry.total);
      const label = String(entry.label || "").trim();
      if (Number.isSafeInteger(qty) && qty > 0 && Number.isSafeInteger(total) && total >= 0 && label) {
        offers.push({qty,total,label});
      }
      continue;
    }
    const label = String(entry || "").trim();
    if (!label) continue;
    const match = label.match(/^買\s*(\d+)\s*送\s*(\d+)$/);
    if (match && Number.isSafeInteger(price) && price > 0) {
      const paid = Number(match[1]), gift = Number(match[2]);
      if (paid > 0 && gift > 0 && Number.isSafeInteger(paid+gift) && Number.isSafeInteger(price*paid)) {
        promotionTexts.push(label);
        offers.push({qty:paid+gift,total:price*paid,label});
      }
    }
  }
  return {offers,promotionTexts};
}

function salesOverride(override = {}) {
  return Object.fromEntries(
    SALES_OVERRIDE_FIELDS
      .filter((field) => override[field] !== undefined)
      .map((field) => [field, sanitizeCurrentCopy(override[field])])
  );
}

function formalCopy(id, value = {}) {
  return {...value, ...(FORMAL_PRODUCT_COPY[id] || {})};
}

function authorityProduct(id) {
  return (getCurrentAuthority().products || []).find((item) => item.id === id) || null;
}

function currentAuthorityOverride(id, merged = {}) {
  const official = authorityProduct(id);
  if (!official) throw new Error(`${id} 缺少目前正式產品權威`);
  const spec = String(official.specification || "").trim();
  const usage = (Array.isArray(merged.usage) ? [...merged.usage] : []).map(sanitizeCurrentCopy);
  if(official.usageAdjustment&&!usage.includes(official.usageAdjustment))usage.splice(1,0,official.usageAdjustment);
  if (official.usagePrimary) {
    if (usage.length) usage[0] = official.usagePrimary;
    else usage.push(official.usagePrimary);
  }
  const aliases = (Array.isArray(merged.aliases) ? merged.aliases : [])
    .map((v) => sanitizeCurrentCopy(String(v || "").trim()))
    .filter(Boolean)
    .filter((v) => id !== "guilu-drink-30" || !/瓶/.test(v))
    .filter((v) => id !== "guilu-jiao" || !/^一斤$/.test(v));
  const cleaned = sanitizeCurrentCopy({
    description: merged.description,
    storage: merged.storage,
    fit: merged.fit,
    purposeDirection: merged.purposeDirection,
    physicalScalePolicy: merged.physicalScalePolicy,
  });
  return {
    name: official.name,
    displayName: official.name,
    specification: spec,
    size: spec,
    spec,
    ingredients: official.ingredients || merged.ingredients,
    ...(String(official.detailUnitApprox || "").trim() ? {detailUnitApprox: String(official.detailUnitApprox).trim()} : {}),
    ...(official.usagePrimary ? {usage} : {}),
    ...(official.usageAdjustment ? {usageAdjustment:official.usageAdjustment} : {}),
    aliases,
    ...Object.fromEntries(Object.entries(cleaned).filter(([, v]) => v !== undefined)),
  };
}

function photoOverride(id) {
  const photo = getPhotoAuthority();
  const original = String(photo?.products?.[id] || "").trim();
  const official = authorityProduct(id);
  const productImage = String(official?.approvedProductImage || "").trim();
  const detailedDm = String(official?.approvedDm || "").trim();
  if (!original) throw new Error(`${id} 缺少 products-v3 正式產品原圖權威`);
  const customerProductImage = productImage || original;
  const customerDm = detailedDm || customerProductImage;
  return {
    image: customerProductImage,
    imageUrl: customerProductImage,
    image_url: customerProductImage,
    dmImage: customerDm,
    officialOriginalImage: original,
    imagePolicy: "current-approved-product-images-plus-separate-corrected-dm-preserve-products-v3-identity",
  };
}

function applyMaster(data) {
  const policy = getMaster();
  const authority = getCurrentAuthority();
  const productOverrides = policy.products || {};
  const comboOffers = Array.isArray(policy.comboOffers) ? sanitizeCurrentCopy(policy.comboOffers) : [];

  // LINE 對外與可見文字知識依目前公開產品權威清單顯示；暫緩產品僅保留在 authority 作內部資料，
  // 在使用者明確重新啟用前，不得進產品卡、推薦、公開文字知識或主動回覆。
  data.products = (data.products || []).filter((product) => productOverrides[product.id]).map((product) => {
    const rawOverride = formalCopy(product.id, productOverrides[product.id] || {});
    const override = salesOverride(rawOverride);
    const normalized = normalizeProductOffers(product, override);
    const quantityOptions = [...new Set([
      ...(Array.isArray(product.quantityOptions) ? product.quantityOptions : [1, 2, 3, 5]),
      ...normalized.offers.map((offer) => offer.qty),
    ].map(Number).filter((v) => Number.isFinite(v) && v > 0))];
    let merged = {
      ...sanitizeCurrentCopy(product),
      ...override,
      ...photoOverride(product.id),
      offers: normalized.offers,
      promotionTexts: normalized.promotionTexts,
      quantityOptions,
    };
    merged = {...merged, ...currentAuthorityOverride(product.id, merged)};
    if (!merged.physicalScalePolicy) merged.physicalScalePolicy = "uniform-only-preserve-realistic-product-scale";
    // LINE OA 商品卡與下單流程可呈現經銷售母資料核准的末端售價。
    // 不從官網公開母資料或舊 data.json 推定價格；未知售價維持人工詢價。
    const verifiedPrice = Number(rawOverride.price);
    const retailApproved = rawOverride.quoteOnly === false &&
      Number.isFinite(verifiedPrice) && verifiedPrice > 0;
    if (retailApproved) {
      merged.price = verifiedPrice;
      for (const key of ["originalPrice","originalPriceText","priceText"]) {
        if (rawOverride[key] === undefined || rawOverride[key] === null) delete merged[key];
      }
      merged.quoteOnly = false;
      merged.priceLabel = String(rawOverride.priceLabel || "末端售價");
      merged.offers = normalized.offers;
      merged.promotionTexts = normalized.promotionTexts;
    } else {
      for (const key of ["price", "originalPrice", "priceText", "originalPriceText"]) delete merged[key];
      merged.quoteOnly = true;
      merged.priceLabel = "最新價格請由 LINE 客服確認";
      merged.offers = [];
      merged.promotionTexts = [];
    }
    delete merged.variants;
    delete merged.variantSelectionMode;
    return merged;
  });

  data.offers = {comboOffers};
  data.combos = rootCombos(comboOffers);
  data.retentionOffers = {
    combos: Object.fromEntries(comboOffers.map((combo) => [combo.name, "可依組合內容、數量與需求協助整理較適合的方案。"])),
  };
  data.fulfillmentPolicy = {...(authority.fulfillmentPolicy || policy.fulfillmentPolicy || {})};
  data.payments = Array.isArray(policy.payments) ? policy.payments : (data.payments || []);
  data.shipping = Array.isArray(policy.shipping) ? policy.shipping : (data.shipping || []);
  data.store = policy.store ? {...policy.store} : (data.store || {});
  data.trialCampaign = sanitizeCurrentCopy({...(policy.trialCampaign || data.trialCampaign || {}), ...(authority.trialCampaign || {})});
  data.trialPosterAuthority = sanitizeCurrentCopy({...(authority.trialPosterAuthority || {})});
  data.runtime = {
    ...(data.runtime || {}),
    imagePolicy: {
      ...((data.runtime || {}).imagePolicy || {}),
      ...(policy.imagePolicy || {}),
      actualProductPhotoAuthority: getPhotoAuthority().version,
      customerMainImageSource: "current-user-confirmed-product-images",
      detailedDmSource: "separate-corrected-dm",
      productIdentityReference: "products-v3-user-approved-originals",
      productsV2Use: "legacy-reference-only",
      productScalePolicy: "uniform-only-no-stretch-preserve-real-product-proportion",
      dmFallback: "approved-product-image-only-if-detailed-dm-missing",
    },
    productMainImageSource: "current-user-confirmed-product-images",
    detailedDmSource: "separate-corrected-dm",
    productIdentityReference: "products-v3-user-approved-originals",
    productsV2Use: "legacy-reference-only",
    productScalePolicy: "uniform-only-no-stretch-preserve-real-product-proportion",
    formalCopyVersion: authority.version,
    formalCopyAuthority: authority.authority,
    knowledgeProductCount: Array.isArray(authority.knowledgeProductIds) ? authority.knowledgeProductIds.length : data.products.length,
    approvedMediaProductCount: Object.keys(getPhotoAuthority().products || {}).length,
    trialAuthority: "assets/data/official-products.json",
    contentApproval: {
      mode: "review-only",
      defaultStatus: "pending_review",
      scheduleRequiresApproval: true,
      publishRequiresApproval: true,
      lineVoomManualOnly: true,
    },
  };
  data.salesMasterVersion = `${policy.version}-authority-driven-current`;
  data.salesMasterSource = `${policy.source}; product image / detailed DM / trial roles separated by current official authority`;
  data.currentProductAuthorityVersion = authority.version;
  data.productPhotoAuthorityVersion = getPhotoAuthority().version;
  return data;
}

fs.readFileSync = function patchedReadFileSync(file, ...args) {
  const result = originalReadFileSync(file, ...args);
  try {
    const resolved = path.resolve(String(file));
    if (resolved === path.join(__dirname, "data.json")) {
      const encoding = typeof args[0] === "string" ? args[0] : args[0]?.encoding;
      const text = Buffer.isBuffer(result) ? result.toString(encoding || "utf8") : String(result);
      return JSON.stringify(applyMaster(JSON.parse(text)), null, 2);
    }
  } catch (error) {
    console.error("仙加味正式銷售主檔套用失敗：" + error.message);
    throw error;
  }
  return result;
};

module.exports = {
  applyMaster,
  getMaster,
  getCurrentAuthority,
  getPhotoAuthority,
  rootCombos,
  normalizeProductOffers,
  salesOverride,
  formalCopy,
  authorityProduct,
  currentAuthorityOverride,
  photoOverride,
  sanitizeCurrentCopy,
  FORMAL_PRODUCT_COPY,
  SALES_OVERRIDE_FIELDS,
};


