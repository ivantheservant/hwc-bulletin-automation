# 週報 AI 助手第一階段：結果

## 一、每組進度

| 組別 | 狀態 | Commit |
|---|---|---|
| A　功能盤點 | 已完成 | 見下一次更新 |
| B　指令的核對和執行、〔貼上指令（AI 助手）〕 | 未做 | |
| C　「週報現況」 | 未做 | |
| D　自動收件 | 未做 | |
| E　Gemini Skill | 未做 | |

## 二、Ivan 要做的事

（完成 E 組之後寫）

## 三、功能盤點表

分類：**查**＝只查詢；**可還原**＝可以還原的寫入；**確認碼**＝不能還原或會影響其他人，要分兩步；**不開放**＝不應該經對話做。
「第一階段」一欄寫明今次有沒有開放。之後各組以這個表為準。

### 3.1 資料來源（決定哪些欄位可以經指令填寫）

`saveWeekFromWebApp_()` 只接受「填寫介面」擁有的欄位。其他工作表或內容表帶入的欄位，它會整次拒絕（`CONTENT_SHEET_READONLY`）；
就算繞過它直接寫，亦會被每 30 分鐘一次的內容表自動同步蓋過。所以：

| 內容 | 資料來源 | 第一階段可否經指令填寫 |
|---|---|---|
| 程序表大標題、序樂、宣召出處、宣召經文、誦讀（覆寫）、詩歌頌讚、詩班項目名稱、詩班曲名 | 填寫介面 | 可以 |
| 本週獻花、下週獻花、下週事奉標題、代禱區塊標題、人數表標題 | 填寫介面 | 可以 |
| 浸禮主禮、入會禮主禮、孩童奉獻禮主禮、受浸肢體、入會肢體、奉獻孩童 | 填寫介面 | 可以，只限浸禮合堂主日 |
| 家事報告、代禱事項、團契聚會、財政報告（奉獻） | 內容表 | **不開放**：會被內容表自動同步蓋過，現有儲存函式亦會拒絕 |
| 上週崇拜人數（十二格、合堂三格、統計日期） | 內容表 | **不開放**：原因同上 |
| 讀經經文、證道講題、回應詩歌 | 內容表「崇拜程序」 | **不開放**：原因同上 |
| 程序範本、程序增刪、清單次序與刪除 | 填寫介面 | **不開放**：會改變整份版面，或者是系統內部格式，不是文字或數字欄位 |
| 事奉名單 | 職事表（唯讀），填寫介面可以覆寫 | 只開放「更新事奉名單」（改回跟隨職事表） |

### 3.2 填寫介面的功能（`api…`）

| 功能 | 分類 | 現有函式 | 需要甚麼資料 | 怎樣還原 | 第一階段 |
|---|---|---|---|---|---|
| 主日清單 `apiListWeeks` | 查 | `listWeeksForWebApp_()` | 無 | — | 「週報現況」使用 |
| 開頁資料 `apiBootstrap` | 查 | `listWeeksForWebApp_()`、`loadWeekForWebApp_()` | 無 | — | 不需要 |
| 載入主日 `apiLoadWeek` | 查 | `loadWeekForWebApp_()` | 主日 | — | 「查詢主日」 |
| 程序表即時預覽 `apiPreviewProgram` | 查 | `previewProgramForWebApp_()` | 主日、草稿 | — | 不需要 |
| 本季待填清單 `apiQuarterMissingReport` | 查 | `quarterMissingFieldsReport_()` | 季度 | — | 改用同一份欠缺資料（資料模型的 `missing`），以主日為單位：「查詢欠缺」 |
| 職事表分歧 `apiRosterDiffReport` | 查 | `rosterDiffReport_()` | 主日 | — | 不需要 |
| 「以職事表覆寫」清單 `apiGetRosterFetchCandidates` | 查 | `getRosterFetchCandidates_()` | 主日 | — | 「更新事奉名單」第一步 |
| 版本清單、版本差異 `apiListWeekSnapshots`、`apiDiffWeekSnapshot` | 查 | `listWeekSnapshotsForWebApp_()`、`diffWeekSnapshotForWebApp_()` | 主日、版本 | — | 還原時內部使用 |
| 發佈狀態 `apiGetPublishStatus` | 查 | `publishPanelDataForWebApp_()` | 無 | — | 不需要（「週報現況」直接看發佈紀錄） |
| 上線前檢查、發佈版本記錄、季度作業面板 `apiGoLiveReport`、`apiPublishRevisionsReport`、`apiGetQuarterOpsPanel` | 查 | `goLiveReport_()`、`publishRevisionsReport_()`、`quarterOpsPanelData_()` | 無／季度 | — | 不開放：管理員工具 |
| 各項「預覽」 `apiPreviewContentImport`、`apiPreviewQuarterContentImport`、`apiPreviewCreateWeeks`、`apiPreviewContentSheetBuild`、`apiPreviewContentSheetInvite`、`apiPreviewCreateSpecialService`、`apiPreviewSpecialContentSource`、`apiPreviewCancelSpecialService` | 查 | 同名的 `preview…_()` | 主日或季度 | — | 不需要 |
| 儲存 `apiSaveWeek` | 可還原 | `saveWeekFromWebApp_()` | 主日、欄位、原值、最後儲存時間 | 每週版本記錄（`WEBAPP_SAVE`） | **「填寫欄位」** |
| 還原版本 `apiRestoreWeekSnapshot` | 可還原 | `restoreWeekSnapshotFromWebApp_()` | 主日、版本 | 還原之前會先存一個版本 | 不直接開放：它會還原整個主日，會蓋走其他人的改動。「還原批次」只取版本內該批改過的欄位，再經 `saveWeekFromWebApp_()` 寫回 |
| 以職事表覆寫 `apiFetchFromRoster` | 確認碼 | `fetchFromRosterForWebApp_()` | 主日、要改的崗位 | 覆寫記錄保留，經 `saveWeekFromWebApp_()` 重新啟用 | **「更新事奉名單」** |
| 下載 Word `apiDownloadBulletinDocx`、開啟預覽 `apiOpenWordPreview` | 可還原 | `generateBulletinDocx_()` | 主日 | 不用還原（只更新雲端硬碟上的 Word） | **「電郵給我」**只用 `generateBulletinDocx_()`，不更新雲端硬碟的最新 Word |
| 由內容表匯入 `apiRunContentImport`、`apiAutoImportWeek`、`apiRunQuarterContentImport` | 可還原 | `applyContentImport_()` 等 | 主日或季度 | 每週版本記錄；清單要在內容表改 | 不開放：系統每 30 分鐘自動做 |
| 補抓空白的事奉欄位 `apiBackfillRoster` | 可還原 | `backfillRosterForQuarter_()` | 季度 | 每週版本記錄 | 不開放：範圍是整季，會改到已發佈的主日 |
| 重設這一週 `apiResetWeek` | 確認碼 | `resetWeekFromWebApp_()` | 主日 | 重設之前會先存一個版本 | 收到就拒絕 |
| 建立本季週報、內容表 `apiRunCreateWeeks`、`apiRunContentSheetBuild` | 不開放 | `runCreateBlankWeeks_()`、`runContentSheetBuild_()` | 季度 | 沒有簡單方法 | 收到就拒絕 |
| 寄出內容表連結 `apiRunContentSheetInvite` | 不開放 | `runContentSheetInvite_()` | 季度 | 寄出後不能收回 | 收到就拒絕 |
| 特別崇拜 `apiCreateSpecialService`、`apiSetSpecialContentSource`、`apiCancelSpecialService` | 不開放 | `createSpecialService_()` 等 | 日期、名稱 | 取消後可以恢復 | 收到就拒絕 |
| 發佈、寄出 `apiRunPublish` | 不開放 | `runPublishFlow_()` | 主日、收件組別等 | 寄出後不能收回 | 收到就拒絕，留待下一階段 |
| 記住發佈勾選、回報錯誤 `apiSavePublishPrefs`、`apiLogClientError` | 不開放 | 內部使用 | — | — | 不需要 |
| 季度填寫表衝突 `apiResolveFillConflicts`、講員表格 `apiGetSpeakerFormStatus`、`apiCreateSpeakerForm`、`apiRefreshSpeakerFormDates` | 不開放 | 已停用 | — | — | 不需要 |

### 3.3 主要選單功能

| 功能 | 分類 | 現有函式 | 怎樣還原 | 第一階段 |
|---|---|---|---|---|
| 檢查工作表結構、設定差異檢查、關於本系統、重新載入設定 | 查 | `menuCheckSheetSchema_()` 等 | — | 不開放：管理員工具 |
| 測試讀取職事表、檢查職事表分歧、預覽本週週報資料、本季待填清單、尊稱未設定報告 | 查 | `menuTestReadRoster_()` 等 | — | 不需要（會重寫 `Diagnostics`） |
| 上線前檢查、完成度自我檢測、檢查授權範圍、不變量檢查、各項診斷、查看觸發器狀態 | 查 | `menuRunGoLiveCheck_()` 等 | — | 不開放：管理員工具 |
| 產生本週／本季週報（Word）、預覽週報郵件內容 | 可還原 | `menuGenerateBulletinDocx_()` 等 | 同一個檔案的版本記錄 | 只開放「電郵給我」 |
| 從內容表匯入、補抓空白的事奉欄位、整理清單次序、由常設時間表產生團契、還原到某個備份 | 可還原 | `menuImportFromContentSheet_()` 等 | 版本記錄或季度備份 | 不開放：範圍是整季 |
| 封存、取消封存、立即整理舊季度 | 不開放 | `menuArchiveQuarter_()` 等 | 取消封存 | 收到就拒絕 |
| 試寄週報、試寄草稿預覽信、寄出內容表連結、發佈相關 | 不開放 | `menuTestSendBulletin_()` 等 | 寄出後不能收回 | 收到就拒絕 |
| 初始化工作表、工作表保護、安裝或移除觸發器、停用舊功能、修復文字欄位、尊稱設定、授權 | 不開放 | `menuInitializeAllSheets_()` 等 | — | 收到就拒絕 |
| 自測、亂行機、全季流程演練 | 不開放 | `menuRunSelfTest_()` 等 | — | 不開放 |

## 四、待 Ivan 決定

（邊做邊加）

## 五、測試、設定和還原方法

開工時的基準（未改動之前）：全部測試檔案通過，五項靜態檢查沒有違規。
