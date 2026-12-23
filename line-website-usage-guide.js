"use strict";

const ROOT = "https://ts15825868.github.io/xianjiawei/";
const RECIPE_INQUIRY = "我從官網料理頁進來，想詢問產品料理與沖泡方式";
const ROUTES = [
  [ /^(?:看成分|商品成分|產品成分|成分做什麼|認識成分|成分用途)$/u,
    "成分小辭典有原料名稱、風味和口感的白話介紹。想找單一成分，也可以用原料或商品名稱搜尋。",
    "成分小辭典", "ingredients.html#ingredient-role-guide" ],
  [ /^(?:原料百科|查原料|查成分|原料與飲食知識)$/u,
    "輸入成分或商品名稱，就能看到原料介紹和對應的商品。",
    "搜尋原料", "hanfang-baike.html#complete-ingredient-index" ],
  [ /^(?:葡萄糖胺|葡萄糖胺是什麼|什麼是葡萄糖胺)$/u,
    "葡萄糖胺的構造和葡萄糖很像，但帶有「胺基」，所以叫胺基糖。它是一個小分子；硫酸軟骨素則像許多小單位串成的長鏈。",
    "認識葡萄糖胺", "hanfang-baike.html#ingredient-glucosamine" ],
  [ /^(?:鯊魚軟骨素|鯊魚軟骨素是什麼|什麼是鯊魚軟骨素)$/u,
    "鯊魚軟骨研究中的「硫酸軟骨素」像一串珠子，是許多小糖單位接成的長鏈。二珍寶和四珍寶外盒則寫「鯊魚軟骨素」。",
    "認識鯊魚軟骨素", "hanfang-baike.html#ingredient-shark-cartilage" ],
  [ /^(?:料理搭配|家常食譜|料理食譜|我從官網料理頁進來，想詢問產品料理與沖泡方式)$/u,
    "想做料理或泡茶？食譜有排骨湯、雞湯和家煮茶；手上有商品，可先按品項查沖泡、取用和保存。",
    "看料理食譜", "recipes.html" ],
  [ /^(?:請問[，、 ]*)?(?:龜鹿膏(?:怎麼加湯|如何入湯|怎麼入湯|怎麼加進(?:雞湯|雞腿湯|排骨湯)|(?:可不可以|可以|能不能|能)(?:直接)?(?:煮湯|同鍋煮|(?:[跟和](?:湯|雞湯|雞腿湯|排骨湯))?一起煮|加(?:到|進)(?:湯裡|雞湯|雞腿湯|排骨湯))嗎?|(?:煮湯|入湯)(?:要|是)(?:一起煮|最後加)嗎)|(?:煮湯|雞湯|雞腿湯|排骨湯)(?:可以|能)加龜鹿膏嗎)$/u,
    "龜鹿膏可以跟湯一起煮，也可以等湯煮好後先盛一碗，用一點溫熱湯把龜鹿膏化開，再拌回碗裡。兩種都可以，照自己的習慣；份量依包裝，不按人頭倍增。",
    "看龜鹿膏料理用法", "recipes.html#recipe-paste-drink" ],
  [ /^(?:請問[，、 ]*)?(?:(?:二珍寶|四珍寶|膏湯塊|二珍寶[、，和與及]四珍寶(?:膏湯塊)?)(?:怎麼燉|怎麼煮湯|怎麼加湯|何時下鍋|(?:怎麼|如何)加進(?:湯|雞湯|雞腿湯|排骨湯)|(?:可以|能)(?:跟|和)(?:湯|雞湯|雞腿湯|排骨湯)一起煮嗎?)|二珍寶和四珍寶要一起加嗎)$/u,
    "二珍寶或四珍寶膏湯塊選一款即可。雞湯或排骨湯滾後撇沫、轉小火，再依包裝和湯量酌加，燉到化開。家庭鍋不把單碗用量按人頭乘；起鍋前試味，再決定要不要加鹽。",
    "看膏湯塊下鍋方式", "recipes.html#stew-with-blocks" ],
  [ /^(?:一人份怎麼煮湯|家庭份怎麼煮湯|怎麼燉湯|煮湯食譜|燉湯做法|家常湯品)$/u,
    "用瓦斯爐或電磁爐煮湯，湯滾後轉小火再開始計時。排骨湯、雞湯和整支雞腿各有一人份與家庭份，按食材和鍋量選；煮小鍋也要把肉煮熟，不把時間按人數增減。",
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
        "・龜鹿膏：可直接食用、用溫熱水化開；煮湯可同鍋煮，也可盛碗後用溫熱湯拌開。",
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
  const next = path === "ingredients.html#ingredient-role-guide"
    ? { label: "搜尋原料", uri: ROOT + "hanfang-baike.html#complete-ingredient-index" }
    : path.startsWith("hanfang-baike.html")
      ? { label: "成分小辭典", uri: ROOT + "ingredients.html#ingredient-role-guide" }
      : path === "guide.html"
        ? { label: "看料理食譜", uri: ROOT + "recipes.html" }
        : { label: "商品用法", uri: ROOT + "guide.html" };
  return { text: message, items: [{ label, uri: ROOT + path }, next, { label: "人工客服", text: "我要人工客服" }] };
}
module.exports = { websiteUsageReply };
