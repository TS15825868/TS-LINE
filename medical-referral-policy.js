"use strict";

// 個人健康問題先交由仙加味人工客服承接，不自動將客人導到合作中醫師。
// 顧客主動要求中醫師聯絡方式時，才提供外部諮詢連結。
const PERSONAL_HEALTH = /功效|效果|有效|有沒有用|多久有效|改善|治療|預防|疾病|症狀|不舒服|疼痛|腰痠|腰酸|膝蓋|關節|睡眠|失眠|血糖|血壓|膽固醇|免疫|明目|補血|補氣|壯陽|腎虛|肝腎|眼睛|服藥|用藥|藥物|正在吃藥|吃藥|中西藥|藥一起|孕婦|懷孕|備孕|哺乳|兒童|小孩|慢性病|過敏|手術|化療|洗腎|適不適合吃|適不適合食用|能不能吃|可以吃嗎|我能吃嗎|我適合|適合我|適用於我|我的體質|身體狀況|病史|體質|燥熱|上火|副作用|禁忌|醫生建議|醫師建議/;
const ASK_DOCTOR = /^(?:找中醫師|中醫師諮詢|醫師諮詢|找醫師|章無忌|章無忌中醫師|@changwuchi|醫生諮詢|醫師轉介|轉介中醫師|我要中醫師諮詢|我想找中醫師|請介紹中醫師|請轉介中醫師)$/;
const URGENT = /胸痛|胸口劇痛|呼吸困難|喘不過氣|意識不清|昏迷|疑似中風|口眼歪斜|單側無力|嚴重出血|大量出血|抽搐不止|自殺|想不開|傷害自己/;


const NEW_URGENT = /胸悶|胸口悶|喉嚨(?:腫|肿)|喉頭(?:腫|肿)|呼吸不順|呼吸不暢|呼吸不過來|呼吸急促|喘不上氣/u;
const ADVERSE = /頭暈|頭昏|暈眩|眩暈|嘔吐|想吐|噁心|腹痛|肚子痛|腹瀉|拉肚子|起疹|皮疹|心悸|嘴唇(?:腫|肿)|口唇(?:腫|肿)/u;
const FOOD_QUALITY = /發霉|發黴|黴斑|霉斑|變質|腐敗|腐爛|酸臭|異味|臭味|脹包|膨罐|滲漏|漏液|包裝(?:破損|破裂)|瓶身(?:破損|破裂)|瓶蓋(?:破損|破裂)/u;
// Skip explicit local negatives and prevention-only wording, not a later
// positive symptom. Keep the original urgent rules conservative.
function hasPositiveMatch(value, pattern) {
  const text=String(value||"").normalize("NFKC");
  for(const m of text.matchAll(new RegExp(pattern.source,"gu"))) {
    const prefix=text.slice(Math.max(0,m.index-12),m.index);
    if(/(?:有沒有|會不會|有没(?:有)?|会不会)(?:(?:再|任何|出現|發生|感到|覺得|看到|聞到)){0,2}\s*$/u.test(prefix)) return true;
    if(/(?:沒有|没(?:有)?|沒|無|並無|未|不曾|不會|並未|避免|防止|預防)(?:(?:再|任何|出現|發生|感到|覺得|看到|聞到)){0,2}\s*$/u.test(prefix)) continue;
    return true;
  }
  return false;
}
function isFoodAdverseQuestion(value) {
  const text=String(value||"").trim();
  return hasPositiveMatch(text,ADVERSE) || (
    /(?:吃|喝|食用|飲用|服用|試喝|試飲)(?:了|完|後|下去)|試喝後|食後|龜鹿膏|龜鹿飲|鹿茸粉/u.test(text)
    && hasPositiveMatch(text,/不舒服|不適|過敏/u));
}
function isFoodQualityQuestion(value) {
  return hasPositiveMatch(value,FOOD_QUALITY);
}
function isSensitiveHealthQuestion(value) {
  const text = String(value || "").trim();
  return PERSONAL_HEALTH.test(text) || ASK_DOCTOR.test(text) || isFoodAdverseQuestion(text);
}

function isExplicitDoctorReferralRequest(value) {
  const text = String(value || "").trim();
  return ASK_DOCTOR.test(text)
    || /(?:章無忌|@changwuchi)/.test(text)
    || /(?:我想|我要|請|可以|幫我|能否).{0,10}(?:找|聯絡|介紹|轉介).{0,5}(?:中醫師|醫師|醫生)/.test(text);
}

function isEmergencyHealthQuestion(value) {
  return URGENT.test(String(value || "")) || hasPositiveMatch(value,NEW_URGENT);
}

module.exports = { isSensitiveHealthQuestion, isExplicitDoctorReferralRequest, isEmergencyHealthQuestion, isFoodAdverseQuestion, isFoodQualityQuestion };
