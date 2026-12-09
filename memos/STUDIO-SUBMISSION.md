# Studio 上架提交：隨手記 0.1.0

- 原始碼分支：`feat/memos-0.1.0`（基於 `origin/main` `245ae99`；待擁有者核准後推播公開程式庫 `Jobdoing/Studio_Plugin` 並建立 PR，PR 連結於建立後補註）
- 狀態：依 Studio `docs/operations/plugin-submission-standard.md` 準備完成，交付固定原始碼 commit、未簽章可重現安裝包與交付報告，交由 Studio 主控審查、測試機驗證與擁有者簽章上架；外掛專案不自行簽章、發布或部署。
- 固定原始碼 commit SHA、檔案清單雜湊（`FILES.sha256`）、ZIP SHA-256 與逐項自查見 [0.1.0 交付報告](docs/submission-0.1.0.md)。

## 識別與安裝來源

- Plugin id：`memos`
- 顯示名稱：隨手記
- 版本：`0.1.0`
- 原始碼：`plugin/memos/`
- Plugin 安裝包：`releases/0.1.0/memos-0.1.0.zip`（未簽章，109,523 bytes）
- 檔案清單雜湊輸入：`releases/0.1.0/FILES.sha256`
- 完整性核對：`releases/0.1.0/SHA256SUMS`
- 授權：沿用 repo 根目錄 Apache-2.0。

## 上架內容

提供 Studio5 原生純前端隨手筆記與工地記事流，所有筆記、附件、草稿與衝突對話皆透過 `studio.*` SDK 完成，不需自建後端或外部伺服器：

- **雙可見度隔離（皆跟隨目前選擇案場）**：
  - **案場公開（`scope: "project"`）**：同案場所有成員皆可見並可協作更新，唯讀帳號自動停用寫入並提示。
  - **案場個人（`scope: "user"` + `body.projectKey`）**：僅本人可讀寫，並以 `where: { '$.projectKey': projectKey }` 依案場分區顯示；未選案場時兩分頁皆停用寫入並提示先選案場。
- **工地範本與檢索**：工具列提供「待辦」、「RFI 釋疑」、「聯絡紀錄」、「排程提醒」、「現場快記」與「`#標籤`」，支援可打勾互動待辦、「僅看未完成」篩選、線性時間純 DOM Markdown 排版（無 `innerHTML`）、`studio.kit.calendar` 日曆與關鍵字搜尋。
- **附件與版本保護**：圖片經 `studio.photo.compress`／`studio.image.compress` 壓縮與 `studio.blob` 上傳讀取（並行上限 3、失敗自動回滾清理），支援燈箱檢視、草稿自動保存（`studio.draft` + `studio.onCanClose`）、即時刷新（`studio.records.watch`）、封存／回收桶還原與衝突處理（`studio.sync.resolveConflict`／`resumeConflict`）。

## 請 Studio 處理

1. 從固定來源 commit `6c9b46302e0327dc6440be393aa64c4d5ddd9577` 在乾淨環境重跑 `package-release.py`（或計算 `plugin/memos/` 7 個檔案排序 SHA-256 Manifest），比對檔案清單雜湊 `79d221da26e0171a10deafdf864c040e54d43cdeef3fe6f536fd467ebf0e630f`。
2. 執行官方嚴格檢查與權限／內容審查（`plugin.json` 無 `uses`、無 `backend`、無 `sources`，平台計算同意範圍僅 `own-data` 與 `print`）。
3. 在測試機隔離案場以真實多人／多瀏覽器環境驗證實際協作衝突、手機與 Safari 實機版面。
4. 經擁有者明確核准後由主控流程簽章並上架（純前端靜態包，無需部署任何後端服務）。

## 已有證據摘要

- 驗證 SDK：Studio5 `origin/main` commit `51679df5f5915a0c84c9a2cfe13c0b651e8d8c23`，瀏覽器實際載入 `/studio-plugin.js` 之 SHA-256 為 `7535dcd8aeb6b647289254abf68b631f7cf7fff3d04d6ef6f00b2f73d05a0707`。
- 官方嚴格檢查（Chrome for Testing `154.0.8037.92`）：PASS，`lint --strict: clean`，零錯誤、零警告，320／375／1024px 無溢出，無 unload／console／network／bridge 失敗。
- 互動流程檢查（`browser-check.mjs`，Chrome for Testing 模擬 SDK）：PASS，驗證草稿切換／`onCanClose`、失敗回滾重試、PNG 二進位上傳解碼、衝突 `theirs`/`mine` 保留附件、`watch`、RFI 範本與僅看未完成、P1/P2/無案場隔離及 320/375/1280px RWD。
- 本機 `plugin-dev` 隔離實殼（`window.origin === 'null'` Opaque Iframe，零 SDK 模擬）：驗證首次授權、無案場阻擋、PNG 上傳與燈箱解碼、待辦勾選重載持久化、與 `Dev Project 1`/`Dev Project 2` 跨案場個人隔離通過。
- 純邏輯與 AST／XSS 防護：`model-check.mjs` PASS（含未變異基準通過與 6/6 變異測試觸發斷言失敗）。
- 可重現打包與安裝：從 `6c9b46302e0327dc6440be393aa64c4d5ddd9577` 乾淨 `git archive` 重建之 `memos-0.1.0.zip`、`FILES.sha256`、`SHA256SUMS` 與交付物逐 byte `cmp` 一致；官方 `installPlugin(..., { strict: true })` 7 個檔案逐 byte 比對通過。

## 重跑指令

從 repo 根目錄執行：

```sh
node memos/checks/model-check.mjs
STUDIO5_CHROME_PATH="/Volumes/Vibe-Temp/browsers/chrome/mac_arm-154.0.8037.92/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" node memos/checks/current-sdk-check.mjs
python3 memos/checks/package-release.py memos/releases/0.1.0
```
