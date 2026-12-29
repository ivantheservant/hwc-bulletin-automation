# 週報 AI 助手第一階段：結果

## 一、每組進度

| 組別 | 狀態 | Commit |
|---|---|---|
| A　功能盤點 | 已完成 | `6227131` |
| B　指令的核對和執行、〔貼上指令（AI 助手）〕 | 已完成；**家事報告、代禱事項、團契、奉獻、人數、讀經經文不能開放**，見第四部分第 1 項 | `b5b69cf`、`12dcd37` |
| C　「週報現況」 | 已完成 | `d88f5ae` |
| D　自動收件（預設關閉） | 已完成；**系統能否讀到 Google 文件的內容，仍未在真實環境驗證**，見第四部分第 2 項 | `732e06d` |
| E　Gemini Skill | 已完成；仍未在 Gemini 實際試用 | `f120fce` |

全部只在本機 commit。沒有 push、沒有部署、沒有寄出電郵、沒有改動任何正式資料；真實試算表只讀過 Config 的幾格測試設定。

## 二、Ivan 要做的事

次序不可以調轉。第 1 至 6 步做完，就可以用「貼上指令」；第 7 至 9 步是自動收件，可以遲些才做。

1. **部署**
   - 在電腦的命令提示字元，到本專案資料夾執行：`deploy.bat "AI 助手第一階段"`。
   - 應該見到：每一步都成功，最後顯示已部署。
2. **初始化工作表（部署之後立即做）**
   - 打開週報試算表，按「週報系統 ▸ 初始化工作表」。
   - 應該見到：完成的對話框，並多了一張 `ChatCommandLog` 工作表。**未按之前，填寫介面會出黃色提示，而且不可以儲存。**
   - 不用重新授權，亦不用重新安裝現有的觸發器：今次沒有增加權限。
3. **核對名單**
   - 打開 Config：`WEBAPP_ALLOWED_EMAILS` 是可以提交指令的人；`EMAIL_ALLOWLIST` 如果不是留空，要包括同一批人，否則他們收不到結果電郵。
4. **建立「週報交收」資料夾**
   - 打開填寫介面，按頂部〔貼上指令（AI 助手）〕，展開「『週報現況』文件和交收資料夾」，按〔建立交收資料夾〕。
   - 應該見到：「已建立『週報交收』資料夾……『週報現況』已更新」。按〔查看狀態〕，再按「開啟交收資料夾」，裏面應該有一份「週報現況」。
   - 看〔查看狀態〕有沒有「⚠ 系統讀不到 Google 文件的內容」。**有這一句，就不要做第 7 至 9 步，並把整句交給 Claude Code。**
5. **試一次貼上指令**（用測試季度 2028T2 一個未發佈的主日；以下日期如果已經發佈，請換另一個）
   - 按〔貼上指令（AI 助手）〕，貼上：
     ```
     #指令｜B1｜2028-04-16｜操作者=測試
     1｜查詢欠缺
     2｜填寫欄位｜欄位=下週獻花｜內容=測試
     #完｜B1｜最後編號 2
     ```
   - 按〔核對〕。應該見到第 1 行是「查詢結果」，第 2 行是「可以執行」。如果第 2 行說要寫「原本=」，即是該格已有內容，照它回覆的內容加上「原本=」，再按〔核對〕。
   - 按〔執行 1 項〕。應該見到第 2 行「已執行」。選擇該主日，「下週獻花」應該是「測試」。
   - 還原：貼上另一批，第一行寫 `B2`，內容是 `1｜還原批次｜內容=B1`，最後一行寫 `#完｜B2｜最後編號 1`。執行之後，「下週獻花」應該回復原來的內容。
6. **安裝 Skill**
   - 檔案：`docs/ai/bulletin-chat/SKILL.md`。安裝方法和職事表的 `roster-chat` 相同。
   - 「本帳戶的設定」有兩行，只留一行：系統帳戶留「My Drive 最外層」；其他同工留「『週報交收』資料夾」。
   - 開新對話，模型選 Auto，第一句說「讀週報現況」。應該見到它寫出「最後更新時間」。
7. **開啟自動收件**
   - 填寫介面〔貼上指令（AI 助手）〕▸ 展開 ▸ 按〔開啟自動收件〕。
   - 應該見到：「已開啟自動收件，每 5 分鐘檢查一次」。如果說讀不到 Google 文件，它不會開啟，請繼續用貼上指令。
8. **試一次自動提交**
   - 在 Gemini 請它填寫一個測試主日的欄位，說「提交」，看完清單再說「確定」。
   - 應該見到：Gemini 給出檔案連結；大約 5 分鐘後，按〔最近的批次〕見到結果。心急可以按〔現在檢查一次〕。
9. **關閉**：任何時候按〔關閉自動收件〕，定時檢查就會移除，資料夾和檔案保留。

**正式使用之前還要改兩個設定**（開工時讀到的現況）：
- `WEBAPP_SIMULATED_TODAY` 現時是 `2028-07-05`。不清空的話，「週報現況」會列出 2028 年 6 月底至 8 月的主日，不是 2027 年 1 月。
- `DRY_RUN` 現時是 `TRUE`。這個狀態下系統不會寄出結果電郵和 Word，確認碼和結果要在〔最近的批次〕看。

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

1. **家事報告、代禱事項、團契、奉獻、人數、讀經經文、講題、回應詩歌要不要在下一階段開放？**
   原因：它們的資料來源是內容表。現有的儲存函式會拒絕；就算直接寫入週報，30 分鐘內亦會被內容表自動同步蓋過。這一階段收到這類指令會拒絕，並請使用者在內容表填寫；Gemini 會把內容整理好，方便貼上。
   建議：開放，但要改為**寫入內容表**（同一個來源，不會被蓋過），由現有的匯入功能帶入週報。這等於改變「週報系統不會寫入內容表的內容」這條規則，所以要你決定。
2. **如果系統讀不到 Google 文件，要不要增加權限？**
   現時用已有的雲端硬碟權限匯出文字。網上資料未能確定這個方法在 Apps Script 一定可行，我亦不可以在真實環境測試；第二部分第 4 步會顯示結果。
   如果不行，建議增加「連接外部服務」權限（`script.external_request`），做法和職事表系統相同。增加之後你要按選單「重新授權」；現有觸發器仍由同一帳戶執行，但應該重新安裝自動寄送觸發器和 Config 改動稽核觸發器，並關閉再開啟自動收件。我沒有加入。
3. **測試模式下，要不要讓結果電郵例外寄出？**
   現時照現有規則，`DRY_RUN=TRUE` 就一封都不寄。建議維持。
4. **貼上指令之後，要不要同樣寄出結果電郵？**
   現時會寄，和自動收件一樣，留一份紀錄。如果覺得太多電郵，可以改為只在自動收件時寄。建議先維持，試用後再決定。
5. **「更新事奉名單」分兩步，要確認碼。**
   它可以還原，但會取消其他同工改過的名字，所以我當作「影響其他人」處理。建議維持。
6. **「電郵給我」只提供 Word。**
   系統現時沒有把週報轉成 PDF 的功能（發佈用的 PDF 是人手上載的）。建議維持 Word。
7. **工作表數目**：文件仍然有幾處寫 23 張，實際現在是 34 張（獨立審查已經提過）。今次沒有改動無關的文字，建議另外處理。

## 五、測試、設定和還原方法

### 測試
- 開工時的基準：114 個測試檔全部通過，五項靜態檢查沒有違規。
- 完成後：**120 個測試檔全部通過**，五項靜態檢查沒有違規。新增六個測試檔，共 82 項：

| 測試檔 | 項數 | 內容 |
|---|---|---|
| `tests/chatcommand.test.js` | 17 | 指令格式、欠行、權限以外的動作、欄位、「原本=」、已發佈和已封存的主日 |
| `tests/chatrun.test.js` | 20 | 執行、重複提交、沒有權限、鎖被佔用、電郵、確認碼、還原、不寫入職事表 |
| `tests/chatpanel.test.js` | 6 | 填寫介面的按鈕和流程 |
| `tests/chatstatus.test.js` | 15 | 「週報現況」的內容、不超過 12,000 字、不含確認碼、共用名單 |
| `tests/chatinbox.test.js` | 19 | 開關、檔案未寫完、別的系統的檔案、鎖被佔用、分段續做、中途停止 |
| `tests/chatskill.test.js` | 5 | Skill 和程式一致、不超過 6,000 字（現時約 3,000 字） |

- 四個原有測試檔的「數目或清單」因為新增了工作表、設定和按鈕而更新：`constants`、`stage3`、`threewaysave`、`writeaction`（連同它的讀寫分類）。沒有放寬任何檢查。
- **只用假資料和假的 Google 服務測試，未在真實環境執行過。** 對話框的版面用本機瀏覽器看過，闊畫面和窄畫面都正常。

### 開工時的 Config 測試設定
`DRY_RUN=TRUE`；`WEBAPP_SIMULATED_TODAY=2028-07-05`；自測沙盒季度 `2030T1`；自測用的職事表季度 `2027T4`；頂部有測試系統的橫幅。和 prompt 寫的（測試資料 2028T2、2027T4）沒有衝突。沙盒季度 `2030T1` 不可以經指令更改。

### 新增的項目
- 工作表：`ChatCommandLog`。
- Config：`CHAT_INBOX_ENABLED`、`CHAT_INBOX_FOLDER_ID`、`CHAT_INBOX_FOLDER_NAME`、`CHAT_INBOX_FILE_PREFIX`、`CHAT_INBOX_LOOKBACK_HOURS`、`CHAT_INBOX_INTERVAL_MINUTES`、`CHAT_TIME_BUDGET_SEC`、`CHAT_STATUS_DOC_ID`、`CHAT_STATUS_DOC_NAME`、`CHAT_STATUS_PAST_WEEKS`、`CHAT_STATUS_FUTURE_WEEKS`、`CHAT_STATUS_MAX_CHARS`。
- 定時檢查：`chatInboxCheckTrigger_`，只在開啟自動收件時存在。
- 權限：沒有增加。
- 程式：`src/Chat*.gs` 八個檔案；`src/DriveShared.gs` 加了七個雲端硬碟函式；填寫介面加一個按鈕和一個對話框。版本號 `2026.12.29`。

### 還原方法
- **一批指令**：用「還原批次」，或者填寫介面的「版本記錄」。
- **停用自動收件**：按〔關閉自動收件〕。
- **整個功能**：先按〔關閉自動收件〕，再用 `git revert` 還原 `f120fce`、`732e06d`、`d88f5ae`、`12dcd37`、`b5b69cf`（由新至舊），然後重新部署。`ChatCommandLog` 工作表和 `CHAT_` 設定留着沒有影響。

### 過程中的一個錯誤
`b5b69cf` commit 之前的敏感資料掃描其實報了六項，我當時沒有看清楚就 commit 了。之後逐項核對，全部是程式的屬性名稱被誤判為網址，沒有真實資料；已在 `12dcd37` 改寫。其後每次都是掃描通過才 commit。

週報 AI 助手第一階段完成，等 Ivan 部署
