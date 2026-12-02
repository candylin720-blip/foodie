# Foodie 美食選擇困難救星

- 網頁：[立即使用 Foodie](https://candylin720-blip.github.io/foodie/)
- GitHub repository：[candylin720-blip/foodie](https://github.com/candylin720-blip/foodie)

Foodie 依地點、口味與預算整理附近店家，使用 OpenStreetMap 開放資料，不需要 Google Maps API 金鑰。

## 回饋與 Google 試算表

網站的回饋表單透過 `api-config.js` 設定的 Apps Script 網頁應用程式寫入 Google 試算表。試算表由部署該 Apps Script 的 Google 帳戶持有，預設不會公開給網站訪客。

要開啟試算表，請使用擁有 Apps Script 的 Google 帳戶登入 [Google Apps Script](https://script.google.com/)，開啟該專案，執行 `initializeFoodie`，再從執行記錄複製試算表網址。

Apps Script 網頁應用程式網址放在公開網站設定中；任何能開啟 Foodie 的人都能送出回饋或建立共享聚餐。

## GitHub Pages 部署

網站已設定 GitHub Actions：每次推送到 `main` 分支都會自動部署到 [Foodie 網頁](https://candylin720-blip.github.io/foodie/)。部署流程位於 `.github/workflows/pages.yml`。

## 專案檔案

- `index.html`：Foodie 網頁
- `api-config.js`：Apps Script API 網址
- `Code.gs`、`appsscript.json`：Apps Script 後端程式與設定
