# 隨手記（memos）0.1.0 交付報告

## 版本與交付物

- 外掛識別：`memos`（顯示名稱：`隨手記`，版本：`0.1.0`）
- 原始碼分支與固定 commit：`feat/memos-0.1.0`（基於 `origin/main` `245ae99`），原始碼固定 commit SHA [`6c9b46302e0327dc6440be393aa64c4d5ddd9577`](https://github.com/Jobdoing/Studio_Plugin/commit/6c9b46302e0327dc6440be393aa64c4d5ddd9577)（分支 commit，尚未合併主線；文件與打包產物另置於後續報告 commit，未更動任何 `plugin/memos/` 程式碼）。
- **檔案清單雜湊（`FILES.sha256` 之 SHA-256，供 Studio §5.1 審查比對）**：
  - `79d221da26e0171a10deafdf864c040e54d43cdeef3fe6f536fd467ebf0e630f`
  - 可重現指令：`(cd memos/plugin/memos && LC_ALL=C shasum -a 256 app.mjs content.zh-Hant.json index.html markdown.mjs model.mjs plugin.json style.css | shasum -a 256)`
- Plugin ZIP：`releases/0.1.0/memos-0.1.0.zip`（109,523 bytes）
  - ZIP SHA-256：`442b9544355e8a69d0ca7b521456bd250f43aa7d4113444a8a35c6f2b7c82953`（依規範另附於 `releases/0.1.0/SHA256SUMS`，審查以檔案清單雜湊為準）
- `plugin/memos/` 檔案清單明細（`releases/0.1.0/FILES.sha256`）：

| 相對路徑 | SHA-256 |
| --- | --- |
| `app.mjs` | `a43b68eb44aa2d0749d1439a3b0415b16c62795a4e424bb06cd55191ec0a22ec` |
| `content.zh-Hant.json` | `9be3b19364b632fb1d6cde2559c74405771caba87e16c93f9ff3463477c15d17` |
| `index.html` | `5410b626a06246d8ff22658b00ecf416a82062266b6179810d5cfe13e1a3e905` |
| `markdown.mjs` | `af7c61887f5668970668c40f8442f867c2d34eae97ea5adc1126689ee1d9c00c` |
| `model.mjs` | `d7ba698531fc734bb0433a6d7d2024edb3192573a34cf1da8f8233bb12fd6854` |
| `plugin.json` | `45aeaed83d7ef304c65949d5a0da7f47ce749939029af32151be7ac9132f7b90` |
| `style.css` | `993538d378df132212dea19b8e946b8fc3a1a3f3d585312aa3a99c9a2e781859` |

- 套件未簽章，且無後端服務包（純前端靜態外掛）；簽章、市集上架與部署皆由 Studio 主控與擁有者執行。

## 這一版的變更

- **給使用者的一句話**：在 Studio5 內直接記下工地待辦、RFI 釋疑、聯絡紀錄與排程提醒並附上現場照片或檔案，可依目前案場分開存放「案場公開」與「案場個人」筆記。
- **工程清單（0.1.0 首版）**：
  - 以 Studio5 原生 `studio.records.*`、`studio.blob.*`、`studio.draft.*`、`studio.kit.calendar` 與 `studio.sync.*` 建立純前端類 Memos 外掛（零外部框架與零外送連線）。
  - 「案場公開」使用 `scope: "project"`；「案場個人」使用 `scope: "user"` 搭配 `body.projectKey` 與 `where: { '$.projectKey': projectKey }` 分區，且未選案場時兩者皆停用寫入。
  - 建立無 `innerHTML` 之線性時間 Markdown AST 解析與純 DOM 繪製（`markdown.mjs`），支援可勾選待辦、C# 等含 `#` 標題、均衡括號連結與外部連結安全白名單（`http/https/mailto/tel` 經 `studio.openExternal`）。
  - 納入工地 5 項範本與「僅看未完成」篩選、草稿即時寫回／`onCanClose({ save })`、上限 3 的 `studio.blob.get` 並行佇列、衝突保留附件邏輯與刪除失敗回滾。
  - 關閉 live `studio.setRoute` 變更（`syncRoute` 為 no-op），避免觸發 Studio5 `AppBlockView` 的 `search` prop 重載 opaque iframe。

## 權限與平台能力呼叫清單（`uses` 與預期同意範圍）

`plugin/memos/plugin.json` 未宣告 `uses`、`backend` 或 `sources`：

```json
{
  "id": "memos",
  "title": "隨手記",
  "kind": "app",
  "version": "0.1.0"
}
```

依 Studio5 `scripts/lib/app-runtime/plugin-consent.mjs` 的 `scopesForManifest` 規則，系統計算預期範圍僅為 `["own-data", "print"]`（皆屬 `ALWAYS_SCOPES`，`requiredScopes` 為空，不需額外授權同意項）；同時配合平台離線同步佇列既有行為（首次於宿主開啟外掛時，若平台顯示「同意使用本外掛資料」提示則依宿主規範同意）。

> 註：`memos/plugin/memos/app.mjs` 第 27 行以 `const sdk = window.studio;` 作為別名。以下以
> `grep -oE "(window\.)?(studio|sdk)(\?\.)?[a-zA-Z0-9_.?]*" memos/plugin/memos/*.mjs memos/plugin/memos/*.html | sort -u`
> 掃描全部原始檔所得之 30 個實際平台能力呼叫清單：

| SDK 呼叫 | 用途 | 對應宣告需求 |
| --- | --- | --- |
| `studio.me` | 取得目前使用者帳號與顯示名稱 | 平台基礎能力（無需 `uses`） |
| `studio.project` | 取得目前選擇案場與唯讀狀態 | 平台基礎能力（無需 `uses`） |
| `studio.onProjectChange` | 切換案場時刷新筆記與草稿 | 平台基礎能力（無需 `uses`） |
| `studio.onRoute` | 讀取初始 `?view=`／`?tag=`／`?memo=` 路由參數 | 平台基礎能力（無需 `uses`） |
| `studio.onCanClose` | 關閉前配合 `{ save }` 寫回或清除草稿 | 平台基礎能力（無需 `uses`） |
| `studio.dirty` | 同步未送出草稿狀態給宿主 | 平台基礎能力（無需 `uses`） |
| `studio.notify` | 顯示送出與恢復提示 | 平台基礎能力（無需 `uses`） |
| `studio.confirm` | 移至回收桶前確認對話框 | 平台基礎能力（無需 `uses`） |
| `studio.copy` | 複製單筆筆記純文字／Markdown | 平台基礎能力（無需 `uses`） |
| `studio.download` | 下載附件或匯出 Markdown 檔 | 平台基礎能力（無需 `uses`） |
| `studio.openExternal` | 於沙箱外開啟連結 | 平台基礎能力（無需 `uses`） |
| `studio.kit.calendar` | 側欄日曆日期與紀錄圓點檢視 | 平台基礎能力（無需 `uses`） |
| `studio.photo.compress` | 上傳圖片壓縮 | 平台基礎能力（`own-data`） |
| `studio.image.compress` | 圖片壓縮降載備援 | 平台基礎能力（`own-data`） |
| `studio.blob.put` | 上傳附件或圖片二進位資料 | 平台基礎能力（`own-data`） |
| `studio.blob.get` | 載入附件預覽圖、燈箱原圖與下載 | 平台基礎能力（`own-data`） |
| `studio.blob.remove` | 上傳失敗回滾或刪除附件清理 | 平台基礎能力（`own-data`） |
| `studio.draft.load` | 依案場與公開／個人分頁還原草稿 | 平台基礎能力（`own-data`） |
| `studio.draft.save` | 暫存編輯中筆記與附件清單 | 平台基礎能力（`own-data`） |
| `studio.draft.clear` | 送出後清除草稿 | 平台基礎能力（`own-data`） |
| `studio.records.list` | 查詢案場公開與案場個人紀錄 | 平台基礎能力（`own-data`） |
| `studio.records.get` | 載入單筆最新紀錄進行編輯與衝突恢復 | 平台基礎能力（`own-data`） |
| `studio.records.create` | 新增筆記 | 平台基礎能力（`own-data`） |
| `studio.records.update` | 更新內文、待辦勾選、釘選或封存狀態 | 平台基礎能力（`own-data`） |
| `studio.records.remove` | 軟刪除移至回收桶 | 平台基礎能力（`own-data`） |
| `studio.records.restore` | 從回收桶還原 | 平台基礎能力（`own-data`） |
| `studio.records.watch` | 訂閱同案場即時更新事件 | 平台基礎能力（`own-data`） |
| `studio.sync.resolveConflict` | 更新／刪除發生版本衝突時由使用者選擇保留版本 | 平台基礎能力（`own-data`） |
| `studio.sync.savedConflict` | 讀取先前選擇稍後處理的衝突暫存 | 平台基礎能力（`own-data`） |
| `studio.sync.resumeConflict` | 進入編輯時續辦既有衝突解決流程 | 平台基礎能力（`own-data`） |

確認沒有呼叫 `studio.ai.*`、`studio.audio.*`、`studio.docs.*`、`studio.http.*`、`studio.query` 或 `studio.jobdone.*`。

## 提交前自查（對照規範第二節逐項）

| 項目 | 結果與說明 |
| --- | --- |
| 官方檢查 | 已設定 `STUDIO5_CHROME_PATH` 指向 Chrome for Testing `154.0.8037.92`（未動用系統 `Google Chrome.app`），以 Studio5 `origin/main` `51679df5f5915a0c84c9a2cfe13c0b651e8d8c23` 官方 `runPluginCheck` 檢查：`lint --strict: clean`，零錯誤、零警告，320／375／1024px 無溢出，無 L6 豁免需求 |
| 權限宣告 | `plugin.json` 無 `uses`；已以 `grep` 掃描全部原始檔核對上述 30 個呼叫，皆屬於基礎平台能力／`own-data`，沒有漏宣告或冗餘宣告 |
| 版本 | `0.1.0` 首次上架版本，未重用任何既有版本號 |
| 秘密與資料 | 跨 `memos/` 搜尋私鑰、token、`.env`、`m2pro`、`m2dev`、`onlywin`、客戶資料等樣式均零命中（`package-release.py` 亦程式拒絕 symlinks、`.env`、`plugin.sig` 與 `.DS_Store`） |
| 資料路徑 | 全數走 Studio5 `records`／`blob`／`draft`，無外部 HTTP 請求或離機儲存目的地 |
| 語言 | 使用者介面文字（含 `content.zh-Hant.json` 與 `index.html`）為繁體中文；程式碼、註解與測試 log 為英文；未於畫面暴露原始錯誤代碼 |
| 隔離環境 | 執行於 `sandbox="allow-scripts allow-forms"` opaque iframe；Markdown 僅放行 `http/https/mailto/tel` 並一律透過 `studio.openExternal(url)` 開啟；無 `<a target="_blank">`、無麥克風／相機存取、無 `allow-same-origin` 假設 |
| 測試證據 | 模擬 SDK、本機開發實殼與未驗證真實裝置／正式站流程分開列示如下；乾淨 `git archive` 重建與提交包逐 byte `cmp` 一致 |

## 驗證證據（區分模擬、本機實殼與未驗證）

### 1. 純邏輯與安全防護（離線單元檢查）

- `node memos/checks/model-check.mjs`：**PASS**。驗證 Markdown AST／XSS 防護、純 DOM 渲染、標籤與待辦計算、範本產生、封存／回收桶／跨案場 `projectKey` 過濾、安全檔名清洗與 `view` 路由往返，且未變異基準通過、6/6 變異測試皆觸發 `AssertionError`。

### 2. 官方 Studio5 檢查與 Chrome for Testing 模擬互動

- `STUDIO5_CHROME_PATH=".../Google Chrome for Testing" node memos/checks/current-sdk-check.mjs`（從 clean worktree 執行）：**PASS**。
  - 比對平台來源：`/Volumes/AI-Model/Studio5` `origin/main` `51679df5f5915a0c84c9a2cfe13c0b651e8d8c23`，瀏覽器實際收到 `/studio-plugin.js` 的 SHA-256 為 `7535dcd8aeb6b647289254abf68b631f7cf7fff3d04d6ef6f00b2f73d05a0707`。
  - 官方 `runPluginCheck`：`lint --strict: clean`，`console errors: none`、`network failures: none`、`rejected bridge calls: none`、`width 320/375/1024: no overflow`，`RESULT: PASS`；官方檢查器既定排除之宿主偵測 404/403（`/api/dashboard/published`、`/api/authoring/memos`）仍照實列出於診斷訊息中，無隱藏任何診斷。
  - 互動流程（`browser-check.mjs`，於 Chrome for Testing `154.0.8037.92` 以本機模擬 `window.studio` 執行）：**PASS**。驗證 350ms 防抖前切換分頁之草稿即時寫回、`onCanClose({ save })` 與存檔失敗阻止關閉、附件上傳失敗／建立失敗時 blob 清理重試、二進位 PNG 實際 `<img>` 解碼、衝突選「使用對方版本」保留對方附件與「覆蓋為我的版本」、`records.watch` 遠端推送、RFI 範本＋僅看未完成勾選消失、案場 P1／P2／無案場切換（含「案場公開」與「案場個人」）與 1280／375／320px 版面。
  - 可重現打包與安裝：`package-release.py` 產出 ZIP 後由官方 `installPlugin(..., { strict: true, expectedId: 'memos' })` 安裝，解開 7 個檔案與原始碼逐 byte 比對通過。

### 3. 本機 Studio5 `plugin-dev` 隔離實殼（Opaque Iframe、零 SDK 模擬）

- 於隔離本機 Studio5 `origin/main` `plugin-dev` 伺服器實測（使用真實 `/studio-plugin.js` bridge 與持久化 JSON/SQLite，並非測試機或正式機）：
  - 確認外掛執行於 `window.origin === 'null'` 的隔離 iframe。
  - 驗證首次同意後載入、未選案場時「案場公開」與「案場個人」皆明確顯示請先選案場並停用寫入。
  - 驗證真實 PNG 上傳經 `/api/app/memos/blobs/...` 寫入、縮圖與燈箱實際 `<img>` 解碼，以及「僅看未完成」勾選待辦重載後狀態持續存在。
  - 驗證切換 `Dev Project 1`／`Dev Project 2` 時，「案場個人」以 `where: { '$.projectKey': projectKey }` 正確隔離各案場個人筆記。

### 4. 乾淨 `git archive` 重建比對

- 從 `6c9b46302e0327dc6440be393aa64c4d5ddd9577` 匯出乾淨 `git archive` 執行 `python3 memos/checks/package-release.py`，產生之 `memos-0.1.0.zip`、`FILES.sha256`、`SHA256SUMS` 與本報告所附產物以 `cmp` 逐 byte 比對完全一致；獨立 shell `LC_ALL=C shasum -a 256 ... | shasum -a 256` 亦輸出相同檔案清單雜湊 `79d221da26e0171a10deafdf864c040e54d43cdeef3fe6f536fd467ebf0e630f`。

## 未驗證與已知限制（逐條列示）

1. **測試機與正式機部署流程**：尚未部署至任何測試機（如 `onlywin`）或正式機，市集安裝／同意／實機專案資料夾整合待 Studio 主控安排。
2. **真實手機、Safari 與觸控操作**：**未驗證**（所有瀏覽器測試僅於 macOS Headless Chrome / Chrome for Testing 執行，尚未實測 iOS Safari、Android Chrome 或桌面 Safari）。
3. **正式環境真實多人並發衝突**：**未驗證**（雙人同時離線後重連衝突目前僅以模擬 SDK 驗證；多帳號真實伺服器同步尚未實機壓測）。
4. **大量附件長時負載與弱網離線佇列恢復**：**未驗證**（弱網中斷重連與大量附件清單效能僅藉程式碼上限控制，尚未於工地弱網壓測）。
5. **平台既有邊界（程式內以 `NOTE(ceiling):` 註明）**：
   - `studio.blob` 目前於平台層為外掛全域命名空間而非案場隔離；本外掛以 `rec-<record_id>-att-<index>-<random>` 隔離鍵名避免衝突，但跨案場儲存層隔離仍須待平台提供 project-scoped blob API。
   - `scope: "user"` 紀錄於平台層目前無獨立 `project_key` 欄位；「案場個人」分區目前以 `body.projectKey` 搭配 `where` 過濾實現，保留 `scope: "user"` 本人專屬隱私保障。
   - `app.mjs` 之 `syncRoute` 故意維持 no-op，避免 live `studio.setRoute` 變更 `window.location.search` 進而觸發平台 `AppBlockView` 重新載入隔離 iframe。

## 後端需求

**無後端**。本外掛為純前端靜態外掛，無後端程式碼、無 `backend` 宣告、無需設定環境變數或資料目錄、無需系統工具（如 `ffmpeg`）或額外對外連線。
