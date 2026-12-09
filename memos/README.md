# 隨手記（memos）

Studio5 原生純前端外掛，提供類 Memos 的隨手筆記與案場記事流，支援「案場公開（`project`）」與「案場個人（`user` + `projectKey`）」雙分頁切換。兩者皆跟隨目前選擇的案場；「案場公開」同案場成員皆可見，「案場個人」僅本人可見。不需自建後端或資料庫，所有筆記、附件、草稿與版本衝突處理皆透過 Studio5 原生 SDK 完成。

## 功能一覽（v0.1.0）

- **雙可見度隔離（皆綁定目前案場）**：
  - **案場公開（`scope: "project"`）**：同案場所有成員皆可檢視與協作更新（唯讀帳號自動停用寫入並提示）。
  - **案場個人（`scope: "user"` + `body.projectKey`）**：僅本人可讀寫，且依目前所選案場區隔顯示，不會跨案場混在一起，也不會對同案場其他成員公開。
  - 未選擇案場時，「案場公開」與「案場個人」皆會提示先於左側選擇案場並停用寫入。
- **工地常用範本與 `#標籤`**：工具列內建「待辦」、「RFI 釋疑」、「聯絡紀錄」、「排程提醒」、「現場快記」與「`#標籤`」快速按鈕，一鍵帶出欄位、預設標籤與可打勾追蹤框；支援「僅看未完成」篩選（全部待辦勾完自動退出清單）、自動從內文擷取 `#標籤`（排除程式碼與網址錨點），搭配 `studio.kit.calendar` 日曆日期與關鍵字搜尋。
- **圖片與檔案附件**：經 `studio.blob` 上傳與載入（圖片自動壓縮、點擊放大燈箱、檔案經 `studio.download` 下載），同時限制並行載入數量以免超過 bridge 上限。
- **生命週期與衝突保護**：支援草稿自動暫存（`studio.draft`）、即時更新（`studio.records.watch`）、釘選、行內編輯、封存／取消封存、回收桶軟刪除／還原、版本衝突對話框（`studio.sync.resolveConflict` / `resumeConflict`）、單筆複製（`studio.copy`）與 Markdown 匯出（`studio.download`）。

## 平台邊界說明

- **附件跨案場共用命名空間**：`studio.blob` 在目前 Studio5 平台層為外掛全域儲存（非案場隔離）。本外掛以 `rec-<record_id>-att-<index>-<random>` 鍵名隔離每筆紀錄的附件，避免碰撞，但跨案場附件存取隔離仍待平台提供 project-scoped blob API 後升級。
- **案場個人筆記之案場分區**：Studio5 平台 `scope: "user"` 資料表目前無獨立 `project_key` 欄位，故「案場個人」係以 `body.projectKey` 搭配 `where` 篩選區分案場，同時保留平台對 `scope: "user"` 的本人專屬隱私保護。
- **離線行為**：沿用 Studio5 離線佇列機制，頁面需於線上開啟；開啟後斷線時新增／編輯／附件寫入會進入平台同步佇列。

## 驗證方式

從 repo 根目錄執行：

```sh
node memos/checks/model-check.mjs
STUDIO5_CHROME_PATH="/Volumes/Vibe-Temp/browsers/chrome/mac_arm-154.0.8037.92/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" node memos/checks/current-sdk-check.mjs
python3 memos/checks/package-release.py memos/releases/0.1.0
```

- `model-check.mjs`：驗證純領域模型、Markdown AST/XSS 防護、路由往返與 mutation checks。
- `current-sdk-check.mjs`：從本機 `/Volumes/AI-Model/Studio5` `origin/main` 建立唯讀隔離快照，使用 Chrome for Testing（可透過 `STUDIO5_CHROME_PATH` 指定）執行官方 `runPluginCheck`（含 `--strict` lint、320/375/1024px 版面檢查與 `/studio-plugin.js` SHA-256 核對）、模擬 SDK 的 Chrome 互動流程檢查（`browser-check.mjs`）、`package-release.py` 打包與 `installPlugin(..., { strict: true })` 安裝比對。
- `package-release.py`：產出未簽章且可重現的 `memos-<version>.zip`、`FILES.sha256` 與 `SHA256SUMS`（含檔案清單雜湊）。
- `preview.mjs`：啟動隔離的本機 Studio5 `plugin-dev` 預覽伺服器（預設 `127.0.0.1:5196`），提供實機平台外殼與真實持久化互動測試。
