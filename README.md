# CEFR 日語能力正式診斷與教學研究平台 (`mcu1544hsu`)

以純 HTML5 + CSS3 + Vanilla JavaScript 製作的 CEFR 介紹與日語綜合診斷平台（繁體中文 `zh-TW` / 日本語 `ja` 雙語介面）。

## 檔案結構

- `index.html` — HTML5 頁面結構（導覽、時間軸、四步驟、A1–C2 對照、登入、筆試、口說 Can-Do、正式報告、教師管理）
- `style.css` — 樣式表（含和風學術配色、響應式排版與列印 PDF 樣式）
- `app.js` — 互動邏輯（雙語切換、本地帳號與 Google/Gemini 串接、亂序抽題、口說 Can-Do 評分、加權細分級演算法、教師後台與 CSV 匯出）
- `.nojekyll` — 停用 Jekyll 處理，讓 GitHub Pages 直接提供靜態原始檔案

## 本地使用

直接用瀏覽器雙擊開啟 `index.html` 即可（建議使用 Chrome 以支援日語即時語音轉寫）。

> 若要啟用 Google OAuth 登入按鈕與穩定的麥克風權限，請透過 GitHub Pages（`https://`）或本地伺服器（`http://localhost`）開啟。
