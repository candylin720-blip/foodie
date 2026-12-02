# Foodie：GitHub Pages + Google 試算表

這個資料夾包含 GitHub Pages 網頁、Google Apps Script 後端，以及 GitHub Pages 自動部署流程。後端負責 OpenStreetMap 店家搜尋、共享聚餐和寫入 Google 試算表的回饋。

## 先設定 Google 後端

1. 用要擁有回饋試算表的 Google 帳戶開啟 [Google Apps Script](https://script.google.com/)。
2. 建立 Apps Script 專案，把 `apps-script/Code.gs` 的內容貼進編輯器並儲存。
3. 在函式選單選 `initializeFoodie`，按「執行」並授權 Google 試算表及外部連線權限。執行記錄會顯示新建的 Foodie 回饋試算表連結。
4. 選「部署 → 新增部署作業 → 網頁應用程式」。執行身分選「我」，存取權選「任何人」，完成部署後複製結尾為 `/exec` 的網址。
5. 將部署網址填入 `api-config.js` 的 `window.FOODIE_API_URL`。

部署網址會放在公開網頁設定中；任何能使用 Foodie 的人都可以送出回饋、建立或加入共享聚餐。Google 試算表本身仍由建立它的帳戶持有，除非你另外分享，其他人無法直接開啟試算表。

## 發佈到 GitHub Pages

建立一個 GitHub repository，將本資料夾內容放到 repository 根目錄，再推送到 `main` 分支。此資料夾附有 GitHub Actions 部署流程。到 repository 的 **Settings → Pages**，將部署來源設成 **GitHub Actions**。工作流程完成後，Pages 設定頁會顯示 `github.io` 網址。

回饋資料會出現在執行 `initializeFoodie` 的 Google 帳戶所建立試算表的「回饋」分頁。本機的 `foodie_feedback.xlsx` 不會放進 GitHub。
