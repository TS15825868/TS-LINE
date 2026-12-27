# 仙加味 LINE OA 正式版

目前正式部署為 **獨立 LINE OA 服務**，正式入口為 `server.js`。

- `package.json` main：`server.js`
- Render prestart：`node tools/sync_sales_master_current.js --write`，先把目前正式權威同步進執行資料並執行 readiness 驗證
- Render start：`node -r ./product-sales-master.js -r ./line-app-bootstrap.js -r ./brand-content-runtime.js server.js`
- LINE OA 不與 ERP、貼文中心或社群發布服務共用啟動入口
- LINE 與 CRM 憑證只從部署環境變數讀取，不寫入 GitHub 或公開前端

## 正式資料權威

目前 LINE OA 依下列層級運作：

1. `assets/data/official-products.json`：目前正式產品名稱、主規格、產品圖、詳細 DM、試喝圖、出貨與媒體角色權威
2. `line-sales-master.json`：價格、促銷、組合、付款配送等銷售基礎資料
3. `line-product-photo-authority.json`：`products-v3` 實際產品外觀、包裝與比例身份參考
4. `tools/sync_sales_master_current.js` + `product-sales-master.js`：啟動時合併並強制套用目前正式權威
5. `data.json`：LINE 正式執行資料

新版使用者確認資料優先於舊規則與舊守門員。柒玄茶・龜鹿調飲粉目前只保留內部資料，對 LINE OA 與公開產品知識均暫時隱藏，直到使用者明確重新啟用。

### 圖片角色不得混用

- **產品介紹主圖**：使用 `official-products.json` 的 `approvedProductImage`，依最新官網公開自有產品主檔（現為四項）及核准選品展示來源分開管理
- **詳細 DM**：使用各產品 `approvedDm`
- **試喝主圖**：固定使用核准的小老闆試喝海報
- **歡迎圖**：使用正式品牌歡迎圖，不得拿料理搭配圖或產品總覽圖代替
- **products-v3**：只作產品實物身份、包裝與比例校正，不直接取代 LINE 一般產品介紹主圖
- 舊 `products-v2`、舊試喝圖、退役 DM 不得恢復成正式顧客顯示來源

## 目前核准公開商品（以官網最新主檔為準）

目前自有公開商品依 `xianjiawei/public-product-master.json`，現有四項：

1. 龜鹿膏：100g／罐
2. 龜鹿飲30cc玻璃罐：30cc／罐，小玻璃裸罐無貼紙，不改瓶型比例
3. 龜鹿飲180cc鋁袋：180cc／包，維持正式狹長鋁袋
4. 鹿茸粉：75g／罐

其他已核准公開精選商品依官網 `partner-catalog.json` 的 `public=true` 與 `products.html` 同時確認；現有參仲四物飲、丹參茶包系列、龜鹿活力飲、二珍寶與四珍寶等五項。LINE 的「看產品」由 `line-public-catalog-runtime.js` 合併正式自有商品與精選商品，不得將四項自有產品誤寫成全部商品。

龜鹿湯塊、龜鹿膠與柒玄茶・龜鹿調飲粉目前屬暫緩公開或內部保留資料，未經最新正式核准，不應因舊 README／舊流程重新出現在顧客商品卡；ERP 的原始資料仍須保留。

產品實物圖片均維持正式包裝、文字與原始比例，不重畫、不裁切、不拉伸；對外展示不混用原廠及仙加味自有商品身份。

## 龜鹿飲價格、試喝與出貨

目前 LINE 銷售資料：

- 30cc：60元／罐；買10送1，共11罐600元
- 180cc：200元／包；買10送1，共11包2,000元
- 30cc 試喝組：3罐試喝品免費，運費自付
- 7-11店到店60元；郵局宅配100元
- 每位顧客、電話及地址限申請一次
- 試喝運費確認完成後才安排製作；試喝組不使用貨到付款
- 30cc／180cc龜鹿飲皆為接單後安排製作，約5～7個工作天完成後安排出貨；物流配送時間另計
- 龜鹿膏、鹿茸粉依現貨狀況安排，不套用龜鹿飲5～7工作天；暫緩公開商品不得在顧客流程自行恢復
- 30cc 目前正式使用資料為每日 1–2 罐；不得由舊「每日一罐」規則覆蓋

價格與活動屬可更新資料；新版正式權威優先，不得由舊 workflow、舊測試或舊文件反向覆蓋。


## LINE OA 商業簡介

LINE Official Account Manager 的「商業簡介」屬 OA Manager 手動發布資料，正式值如下：

- 帳號名稱：仙加味
- 狀態消息：現代漢方生活品牌｜補養，是一種節奏。
- 地址：台北市萬華區西昌街52號
- 營業時間（以 `config/ecosystem-authority-v20260910.json` 為準）：週一至週五 10:00－20:00；週六非固定營業，預約取貨／配送請先洽官方 LINE；週日公休日。
- 網站：仙加味｜連結入口 → https://ts15825868.github.io/xianjiawei/links.html
- LINE OA：@762jybnm
- 頭像：維持正式仙加味 Logo
- 封面：2026-10-04 截圖確認現圖仍含舊 09:30－18:30，且產品為美術化外觀，已判定需更換；新版不把營業時間寫死，產品若出現一律使用正式實物原圖
- 編輯完成後必須在 OA Manager 發布；僅儲存不視為完成

正式權威：`config/ecosystem-authority-v20260910.json > lineBusinessProfile`。
舊「歡迎諮詢」、週一至週六 09:30－18:30，以及封面上的週一至週五 09:30－18:30 均視為退役商業簡介資料。

## Rich Menu

正式顧客端 Rich Menu／快速選單的顯示權威為 **LINE Official Account Manager**。

六個功能區（以 OA Manager 已發布的顧客端選單為準）：

1. 看產品
2. 購物車
3. 幫我推薦
4. 搭配組合
5. 直接下單
6. 商家合作

正式環境預設 `LINE_RICH_MENU_AUTHORITY=oa-manager`。Render 啟動時只做 authority reconciliation：清除過去由 Messaging API 設定的全體 default，讓 OA Manager 的正式快速選單接管；不得自動建立另一張 Rich Menu 覆蓋正式版。

Repo 中的程式版 Rich Menu 只保留為手動備援。只有人工明確決定並設定 `LINE_RICH_MENU_AUTHORITY=messaging-api` 時，才允許 Messaging API 管理。

完整管理規則以 `RICH_MENU_SETUP.md` 為準。

## LINE 回覆與圖片

- 歡迎卡固定「正式歡迎 Hero＋精簡文案＋申請試喝／看產品／幫我推薦／找客服」四入口
- 產品 Flex hero 使用 `aspectMode: fit`
- 30cc、180cc 與其他產品維持各自實際比例
- 產品介紹、正式產品照片、詳細 DM、試喝圖各自使用正確角色
- 非產品說明卡使用 LINE OA 專用 Q 版小老闆情境圖
- 小老闆依推薦、使用、FAQ、客服、品牌與歡迎等語意選擇場景
- 圖片或 Flex 發送失敗時保留純文字備援，不影響顧客取得基本資訊

## 正式關鍵字與流程

主要入口包含：

- `申請試喝`
- `看產品`
- `價格方案`
- `幫我推薦`
- `搭配組合`
- `怎麼使用`
- `常見問題`
- `查看購買清單`
- `直接下單`
- `我要人工客服`

健康相關詢問不得自行宣稱療效；需要專業判斷時導向適當的專業諮詢流程。

## 商家合作與商家採購（2026-10-19）

- 「商家合作」：批發採購、通路寄賣、品牌異業、其他合作；分步收集商家聯絡資訊與需求，確認後通知負責人。
- 「商家下單」「商家採購」「批發下單」「商家訂貨」「批發訂貨」：獨立商家採購詢價流程，收集聯絡方式、商品規格及預估數量、交貨地區與需求。
- 商家採購僅為詢價，**不自動套用零售價、批發價或促銷，不寫入一般消費者 CRM 訂單、不扣庫存、不承諾供貨或合作成立**。
- 報價、付款、交期、配送及正式訂單需經負責人確認。通知透過 OWNER_LINE_USER_ID 及 CHANNEL_ACCESS_TOKEN；未成功推送不得回覆「已通知」。
- 商家取消與重新填寫需可用；測試使用模擬事件，不得建立真實訂單。
- LINE OA Manager 六格維持「看產品／購物車／幫我推薦／搭配組合／直接下單／商家合作」；商家下單由商家合作後續引導或輸入關鍵字進入，不額外更換 Rich Menu。
- 正式上線前須執行 npm test、Webhook 模擬、管理員通知與 Render 部署驗證。

## 正式環境變數

LINE OA 必要：

- `CHANNEL_ACCESS_TOKEN`
- `CHANNEL_SECRET`

Rich Menu 權威：

- `LINE_RICH_MENU_AUTHORITY`：正式環境預設／建議為 `oa-manager`

其他 CRM 或外部服務設定只有在正式程式實際使用時才配置；ERP、社群發布與貼文審核憑證不屬於 LINE OA `start` 的必要依賴。

## 正式檢查

```bash
npm test
npm run check:catalog
npm run guard:full
```

部署前驗收目前會檢查：官網最新核准公開自有產品、精選商品與暫緩公開界線、柒玄茶隱藏、30cc／180cc比例與命名、價格與試喝、出貨政策、歡迎卡、Rich Menu 權威、Webhook、圖片權威與 LINE-only 正式入口。

## 健康檢查

- LINE OA：`/healthz`
- 產品與出貨規格：`/internal/api/v2/fulfillment-policy/healthz`

貼文審核、社群發布與 ERP 的健康檢查由各自獨立正式服務負責。
