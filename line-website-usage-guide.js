"use strict";

const ROOT = "https://ts15825868.github.io/xianjiawei/";
const RECIPE_INQUIRY = "我從官網料理頁進來，想詢問產品料理與沖泡方式";
const ROUTES = [
  [ /^(?:看成分|商品成分|產品成分|成分做什麼|認識成分|成分用途)$/u,
    "想了解成分，可以先看原料是什麼、在配方或料理裡扮演什麼角色。想確認某一款實際含有哪些成分，請以該款包裝標示為準；原料名稱不能拿來推定產品效果。",
    "認識商品成分", "ingredients.html" ],
  [ /^(?:料理搭配|家常食譜|料理食譜|我從官網料理頁進來，想詢問產品料理與沖泡方式)$/u,
    "想做料理或泡茶？食譜有排骨湯、雞湯和家煮茶；手上有商品，可先按品項查沖泡、取用和保存。",
    "看料理食譜", "recipes.html" ],
  [ /^(?:怎麼燉湯|煮湯食譜|燉湯做法|家常湯品)$/u,
    "用瓦斯爐或電磁爐煮湯，湯滾轉小火再開始計時。雞塊、整支雞腿和排骨的做法分開，可按食材直接找。",
    "看家常湯做法", "recipes.html#xjw-recipes-part-2" ],
  [ /^(?:怎麼泡茶|茶怎麼泡|泡茶做法|紅棗枸杞茶怎麼煮)$/u,
    "紅棗枸杞茶可以先煮紅棗，枸杞最後約 3 分鐘再放。家煮茶和原廠茶包分開看；茶包的水量和時間照包裝。",
    "看茶飲泡法", "recipes.html#tea-timing" ],
  [ /^(?:電鍋怎麼用|電鍋怎麼溫一碗|電鍋溫一碗)$/u,
    "用傳統電鍋溫一碗時，碗內飲用水和外鍋水要分開。外鍋水依機型；開關跳起後小心蒸氣，攪到膏湯塊化開。",
    "看電鍋步驟", "recipes.html#steam-a-bowl" ],
  [ /^(?:使用指南|看商品用法)$/u,
    "可以按手上的商品看怎麼沖泡、搭餐和保存。不同品項的份量不要互相套用。",
    "看使用指南", "guide.html" ],
];
function websiteUsageReply(text, { inForm = false } = {}) {
  const value = String(text || "").trim().replace(/[？?。！!]+$/u, "").trim();
  if (value === RECIPE_INQUIRY && !inForm) {
    return {
      text: [
        "手上的商品怎麼用？先看這幾個常見做法：",
        "・龜鹿飲：開封即可飲用，也可以隔水溫熱；開封後請儘速喝完。",
        "・龜鹿膏：可直接食用，或用溫熱水化開。",
        "・鹿茸粉：可加入溫開水、牛奶或豆漿，攪拌均勻。",
        "想看你手上這款的用法，請點「選商品看用法」。如果還找不到答案，再點「人工客服」。",
      ].join("\n"),
      items: [
        { label: "選商品看用法", text: "使用方式" },
        { label: "看食譜", uri: ROOT + "recipes.html" },
        { label: "人工客服", text: "我要人工客服" },
      ],
    };
  }
  const route = ROUTES.find(([pattern]) => pattern.test(value));
  if (!route) return null;
  const [, message, label, path] = route;
  const next = path === "guide.html"
    ? { label: "看料理食譜", uri: ROOT + "recipes.html" }
    : { label: "商品用法", uri: ROOT + "guide.html" };
  return { text: message, items: [{ label, uri: ROOT + path }, next, { label: "人工客服", text: "我要人工客服" }] };
}
module.exports = { websiteUsageReply };
