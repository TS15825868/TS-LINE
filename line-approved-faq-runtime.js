"use strict";
// 仙加味零新增費用問答：只從既有核准的公開答案讀取；不呼叫AI API、
// 不推測醫療適用性、報價、庫存、營業時間，也不取代人工審核。
// 未經明確匹配的詢問交回既有LINE處理流程。
const knowledge=require("./config/ai-commerce-answers.json");
const byId=new Map((knowledge.answers||[])
  .filter(item=>typeof item?.id==="string"&&typeof item?.answer==="string")
  .map(item=>[item.id,item.answer.trim()]));
const retired=/柒玄茶|龜鹿湯塊|龜鹿膠|台興山產/;
const privateOrMedical=/疾病|症狀|治療|醫療|醫師|藥師|用藥|禁忌|懷孕|孕婦|糖尿病|高血壓|血壓|腫瘤|癌症|副作用|關節|疲勞|失眠|手術|中風|心臟病|腎臟病|不舒服|不適|過敏|服藥|疼痛|痛風|發燒|腹瀉|頭暈|胸痛|肚子痛|哺乳|嬰幼兒|小孩|兒童/;

function approvedAnswer(id){
  const answer=byId.get(id);
  if(!answer||retired.test(answer))return null;
  return {id,text:answer};
}

function matchApprovedFaq(question){
  const text=String(question||"").replace(/\s+/g,"").slice(0,300);
  if(!text||privateOrMedical.test(text)||retired.test(text))return null;
  // Storage questions must not fall into purchase-count, direct-use, or warm-use answers.
  // Keep confirmed shipping queries on the separate shipping path.
  const deliveryIntent=/出貨|寄出|運費|配送/;
  const explicitStorageDuration=/隔夜|隔天|過夜|過期|保鮮期|保存期限|有效期限|效期|(?:保存|存放|放|擺|留|冷藏|冷凍)(?:了|過|到)?(?:多久|幾天|幾日|幾個小時|幾小時|幾分鐘|明天|後天|(?:一|1|１)晚)/;
  const storageContext=/保存|存放|冷藏|冷凍|冰箱|常溫|室溫|開封|開罐|開袋|開瓶|拆封|打開後/;
  const timeWindow=/多久|幾天|幾日|多少天|幾小時|幾個小時|幾分鐘|幾個鐘頭|明天|後天|[0-9０-９一二兩三四五六七八九十半]+(?:天|日|晚|小時|個小時|分鐘|個鐘頭)/;
  if(explicitStorageDuration.test(text)||(!deliveryIntent.test(text)&&storageContext.test(text)&&timeWindow.test(text)))return null;
  // Food portion estimates only; never override medical, expiry, ordering or shipping intent.
  const portionQuestion=/吃多久|喝多久|用多久|吃幾次|喝幾次|用幾次|多少次|吃幾天|喝幾天|用幾天|幾天份|用量|份量|幾克|幾匙|水量|濃淡|怎麼泡|怎麼吃|怎麼喝|怎麼使用|一天幾次|一天幾罐|一天幾包|分兩次|分開喝|少量|一顆|彈珠/;
  if(portionQuestion.test(text)&&!/出貨|寄出|運費|價格|多少錢|下單|付款|保存|過期|效期|隔夜|隔天|兩天喝|不舒服|不適|疼痛|功效|效果|有效|改善|吃了會|適合我/.test(text)){
    const products=[[/龜鹿膏/,"gao-use"],[/30(?:cc|毫升|ml)|玻璃罐/i,"portion-drink-30"],[/180(?:cc|毫升|ml)|鋁袋/i,"portion-drink-180"],[/鹿茸粉/,"portion-powder"],[/二珍寶|四珍寶/,"portion-partner"]].filter(([re])=>re.test(text));
    if(products.length===1)return approvedAnswer(products[0][1]);
    if(!products.length&&(/第一次|初次|不敢|不習慣/.test(text)||/^(沖泡水量會影響濃淡嗎|食補沖泡水量怎麼調整|養生茶水量怎麼調整)[？?]?$/.test(text)))return approvedAnswer("portion-general");
  }
  const comparison=/差別|差異|差在哪|不一樣|不同|比較|怎麼選|如何選|哪個好|哪一種/;
  if(/龜鹿膏/.test(text)&&/龜鹿飲/.test(text)&&comparison.test(text))
    return approvedAnswer("difference-gao-drink");
  if(/30(?:cc|毫升|ml)/i.test(text)&&/180(?:cc|毫升|ml)/i.test(text)&&comparison.test(text))
    return approvedAnswer("drink-30-vs-180");
  if(/龜鹿飲|30(?:cc|毫升)|180(?:cc|毫升)/i.test(text)&&
     /多久.*出貨|幾天.*出貨|等多久|出貨要等|製作要多久|多久.*寄出/.test(text))
    return approvedAnswer("drink-shipping");
  if(/龜鹿飲|30(?:cc|毫升)|180(?:cc|毫升)/i.test(text)&&
     /溫熱|加熱|微波|熱喝|熱飲|隔水加熱|冰飲|冷飲/.test(text))
    return approvedAnswer("warm-use");
  if(/龜鹿飲|30(?:cc|毫升)|180(?:cc|毫升)/i.test(text)&&
     /直接飲用|直接喝|開罐.*喝|開封.*喝/.test(text))
    return approvedAnswer("drink-direct-use");
  if(/第一次|初次|新手|沒買過/.test(text)&&/選|買|試喝|哪個|入門/.test(text))
    return approvedAnswer("first-time-choice");
  if(/送長輩|送禮|給長輩/.test(text)&&/送|禮物|禮盒|推薦|選|適合/.test(text))
    return approvedAnswer("gift-for-elder");
  if(/官網|網站/.test(text)&&/直接下單|線上結帳|直接購買|線上購買|可以買|能買/.test(text))
    return approvedAnswer("online-purchase");
  // The existing reviewed brand/manufacturing/package facts have explicit
  // aliases in our authority. Only these stable facts are eligible for exact
  // matching here: never broaden the price, trial, products, or health routes.
  const normalized=text.replace(/[？?。！!，、]+$/u,"");
  const stable = (knowledge.answers || []).find(item =>
    ["self-manufacturing","future-products","package-changes","official-source","brand-story","online-purchase"].includes(item.id) &&
    (item.patterns||[]).some(pattern=>String(pattern).replace(/\s+/gu,"").replace(/[？?。！!，、]+$/u,"")===normalized));
  return stable ? approvedAnswer(stable.id) : null;
}
module.exports={matchApprovedFaq};
