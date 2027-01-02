export default {
  lang: 'zh-TW',
  locale: 'zh-TW',
  name: '繁體中文',
  app: 'FreeSeek',
  title: 'FreeSeek 暢聊｜帶著 DeepSeek 對話繼續寫，讓角色開口說話',
  headline: ['從上一章接著寫。', '聽見角色的聲音。'],
  description:
    '用 FreeSeek 匯入 DeepSeek 聊天記錄，使用自己的 API 金鑰繼續對話。可在 Android、Windows 和網頁閱讀，用 MiMo 或 Gemini 為角色配音。',
  intro:
    '故事寫到一半，人物和伏筆都還在舊對話裡？把對話帶進 FreeSeek，填入自己的金鑰就能接著寫。你也可以替旁白和主角挑選不同的聲音，聽聽這一幕演起來如何。',
  demo: '看示範',
  guides: '使用教學',
  home: '產品首頁',
  skip: '跳到主要內容',
  open: '開啟網頁版',
  android: '下載 Android 版',
  windows: '下載 Windows 版',
  release: '所有版本與檔案驗證碼',
  price: '軟體免費且開放原始碼。閱讀匯入的對話不需要金鑰，API 費用由服務商收取。',
  label: '選擇要看的功能',
  demoTitle: '看看實際操作',
  zoom: '點選畫面即可放大。',
  guideHeading: '你想先試哪一項？',
  instructions: '查看步驟',
  handbook: '使用指南',
  availability:
    'Android、Windows 和網頁版皆支援 13 種介面語言。你可以跟隨系統語言，也可以為 FreeSeek 單獨選擇語言。',
  manual: {
    custom:
      '使用相容於 OpenAI 的服務時，在「{customPath}」輸入服務商提供的網址、金鑰和模型 ID，再點「{providerTestModel}」。如果只有網頁版連不上，請確認服務商是否允許瀏覽器從本站連線。',
    computer:
      '電腦上的入口是「{desktopMemoryPath}」。自訂連線預設不會使用記憶。你可以在「{assistantMemoryDetails}」逐一選擇可使用記憶的連線。手機可建立 Agent 任務，電腦可查看已匯入的任務與成果。',
    iphone:
      '在 iPhone 或 iPad 上用 Safari 開啟網頁版，從「分享」選「加入主畫面」。之後請從同一入口開啟，換瀏覽器前先匯出 ZIP。',
    all: '所有語言',
    language:
      '在網頁版開啟「{languagePath}」，搜尋「繁體中文」並選取。第一次切換時請保持網路連線。選「{languageSystem}」就會依裝置設定顯示。換語言不會改寫對話，想讓模型用繁體中文回覆，直接告訴它即可。',
    use: '查資料、整理長對話',
    search:
      '在側邊欄輸入一句記得的台詞，點搜尋結果就能回到那則訊息。要找圖片，開啟「{search}」後描述想找的內容。也可以先裁剪照片，只傳送要搜尋的部分。搜尋服務會收到你送出的文字或圖片。',
    compress:
      '長對話快滿時，在側邊欄的對話選單選「{compressTitle}」。這次可在「{compressionRangeTitle}」選擇整理較早的對話，保留最近幾輪。模型整理摘要會用掉額度，原文仍留在本機。某一段無法整理時，會保留該段，繼續處理後面的內容。',
    memory:
      '想讓新對話記得你的偏好，在「{memoryPath}」檢視和管理記憶。你可以關閉自動整理，也可以刪除個別記憶。傳送問題時，相關記憶可能一併提供給模型。',
    backupTitle: '換裝置前先備份',
    backup:
      '開啟「{exportPath}」，把 ZIP 另存到裝置以外的安全位置。在新裝置開啟「{importPath}」並選擇原始 ZIP。確認最近的回答和附件能開啟，再清除舊資料。API 金鑰要在新裝置重新設定。',
    web: '網頁版只支援手動 WebDAV 同步，網路硬碟必須允許瀏覽器連線。區域網路配對請用 Android 和 Windows 安裝版。跨應用程式操作只在 Android 上提供。',
    photoTitle: 'iPhone 上傳圖片失敗怎麼辦？',
    photo:
      '回答下方的 2/2 表示正在看第二版回答。若畫面提醒對話尚未儲存，先點「{sessionRecoverySave}」並將 ZIP 存到「檔案」。保留 Safari 網站資料和主畫面圖示。讀不到原圖時，點「＋」重新選取。服務商拒絕上傳時，請檢查權限和檔案額度。',
    report:
      '若問題持續，請到「{diagnosis}」。回報時附上時間、版本和重現步驟。分享前先檢查診斷包，請勿公開金鑰、原圖或對話內容。',
  },
  downloads: '取得 FreeSeek',
  next: '接著看',
  fee: '費用與權限',
  sample: '可以這樣問',
  scopeTitle: '聊天記錄存在哪裡？',
  scope:
    '對話和附件預設存在這台裝置。傳送訊息時，相關內容會交給你選的服務商。你可以自行匯出 ZIP，或開啟雲端硬碟或區域網路同步。',
  billTitle: '費用怎麼算？',
  bill: 'FreeSeek 顯示的是估算金額。文字與語音可能分開計費，請以服務商帳單為準。試聽整章前，先確認所選語音模型的費率。',
  offer: '查看小米 MiMo 費率',
  install:
    'Android 請使用 APK，Windows 請選 x64 安裝程式。網頁版能否連線取決於服務商的瀏覽器政策。',
  disclaimer: 'FreeSeek 是以 DeepSeek chat-demo 為基礎的獨立用戶端，與 DeepSeek 官方無隸屬關係。',
  scenes: {
    'import-deepseek': [
      '搜尋對話',
      '只記得「燈塔」兩個字也找得到',
      '在側邊欄搜尋，點選符合的那句話，直接回到故事現場。從那則回覆建立分支，就能保留原來的結局。',
      '在側邊欄搜尋「燈塔」並找到舊對話',
    ],
    'mimo-tts': [
      '角色配音',
      '不用看名字也聽得出是誰',
      '幫米娜和里歐挑選音色，用小米 MiMo 或 Google Gemini 試聽，也能一邊寫一邊聽。',
      '聊天中的角色清單與個別試聽按鈕',
    ],
    'mobile-agent': [
      '手機 Agent',
      '把讀書會變成三份實用文件',
      '先確認計畫，再產生邀請函、流程和報名表。檢查日期和欄位後，從手機分享給書友。',
      '手機上讀書會的三個成果檔案',
    ],
  },
  links: {
    deepseekPrice: 'DeepSeek API 費率',
    mimoKeys: '建立小米金鑰',
    mimoPrice: '小米 MiMo 費率',
    deepseekKeys: '建立 DeepSeek 金鑰',
    usage: '查看 API 用量',
  },
  sampleChat: {
    story: '燈塔的來信',
    query: '燈塔',
    question: '接著寫米娜拆信的那一幕。',
    answer: '燈塔的門半開著。米娜把信遞給里歐，他一眼就認出了索爾的筆跡。',
    book: '週六讀書會',
    task: '幫我準備讀書會的邀請函、流程和報名表。',
    complete: '三份文件都準備好了，分享前記得確認時間和地點。',
    invite: '邀請函',
    agenda: '讀書會流程',
    list: '報名表',
  },
  roles: ['米娜', '里歐', '索爾'],
  stories: {
    'import-deepseek': {
      title: 'DeepSeek 達到使用上限，如何匯入舊對話繼續聊？',
      lead: '先在官方 App 匯出對話，再透過自己的 API 帳戶繼續。匯入不會重設原帳戶的額度。',
      alt: '資料管理裡的匯入歷史對話入口',
      steps: [
        [
          '保留匯出的 ZIP',
          '在 DeepSeek 官方 App 的設定中，找到資料管理並申請匯出。下載後保留原檔，不用解壓縮。',
        ],
        ['在 FreeSeek 開啟備份', '前往「{data}」，選取 ZIP。檔案較大時，讓應用程式留在前景。'],
        [
          '確認要合併的內容',
          '同名對話可能是不同的記錄。若出現重複項目，先比較時間，再決定留下本機版本或備份版本。',
        ],
        [
          '從最後一幕接著聊',
          '在側邊欄搜尋角色名字，確認最後一則回覆。到「{api}」驗證金鑰，缺少的附件可以重新加入。',
        ],
      ],
      example: '上一章還有哪些線索沒解開？先列兩個，等我選好再往下寫。',
      note: '匯入和閱讀在本機完成。送出問題後，模型服務商才會收到相關內容，並依 API 規則計費。',
    },
    'mimo-tts': {
      title: '如何用小米 MiMo 朗讀 DeepSeek 小說？',
      lead: '先試一小段有兩位角色的對話，確認音色、語言和說話人都對，再繼續聽整章。',
      alt: '角色配音清單與邊生成邊朗讀開關',
      steps: [
        ['選擇朗讀方式', '在「{voice}」選「{settingsRoleVoice}」。聊天模型可以繼續使用 DeepSeek。'],
        [
          '連接語音服務',
          '開啟「{providerSpeechTitle}」並選小米 MiMo。若透過下方連結建立金鑰，請選按量 API。已有連線也可以直接使用。',
        ],
        ['先聽一段對話', '先試聽旁白和主角，儲存後傳送以下範例。等回覆出現，點「{ttsPlay}」。'],
        [
          '同一個人有不同稱呼時',
          '從對話上方打開角色清單，將暱稱加入別名。只想更換一個人的聲音，可以個別修改、試聽並儲存。',
        ],
      ],
      example: '燈塔裡，米娜問里歐這封信是誰寫的。讓兩人各說兩句，標明說話人，再加一句旁白。',
      note: '配音服務商會收到朗讀文字與音色描述。寫故事和合成語音可能分開計費，支援的語言也依模型而異。',
    },
    'sync-android-windows': {
      title: 'Android 和 Windows 如何同步聊天記錄？',
      lead: '在兩台裝置開啟「{sync}」。只搬一次可以用 ZIP，平常輪流使用兩台裝置再考慮同步。',
      alt: '多裝置同步裡的雲端硬碟與區域網路選項',
      steps: [
        [
          '在同一個 Wi-Fi 下',
          '兩端啟用「{syncLanTitle}」。一端選「{syncHost}」，另一端選「{syncJoin}」。掃描或貼上配對碼，確認兩邊數字相同。',
        ],
        [
          '不在同一個網路時',
          '選「{syncCloudTitle}」，填入網路硬碟的 HTTPS WebDAV 位址、帳號和應用程式密碼。分享連結與 NAS 登入頁都不能代替 WebDAV 位址。',
        ],
        [
          '另外設定同步密碼',
          '另設至少 10 個字元的密碼加密副本，兩端用同一組。請妥善保管，遺失後無法解密舊副本。',
        ],
        [
          '核對最後一則訊息',
          '在兩台裝置依序選「{syncNow}」，檢查最新回覆及附件。雲端自動同步要先成功一次，區域網路自動同步則需雙方互相信任。',
        ],
      ],
      note: '同步預設關閉。兩邊都編輯過的對話會保留兩份，刪除一端的記錄不會刪掉另一端。API 金鑰需分別設定，網路硬碟可能收取空間費用。',
    },
    'deepseek-api-key': {
      title: '如何將 DeepSeek API 金鑰加入 FreeSeek？',
      lead: '只看舊對話不必設定金鑰。要開始聊天，再用自己的 DeepSeek 開放平台帳戶建立金鑰。',
      alt: 'API 服務裡的金鑰輸入框和驗證按鈕',
      steps: [
        [
          '在官方平台建立金鑰',
          '從下方連結登入 DeepSeek，在 API Keys 建立金鑰並妥善保存。別把金鑰貼進對話或截圖。',
        ],
        ['在 FreeSeek 驗證', '開啟「{api}」，選 DeepSeek，貼上金鑰並點「{settingsVerifySave}」。'],
        ['做個簡短測試', '新增對話，請模型只回答「收到」。回覆正常後，到平台核對用量。'],
        [
          '連不上時',
          '先核對金鑰與 API 餘額。只有網頁版失敗時，試試 Android 或 Windows 版，確認是否為瀏覽器連線限制。',
        ],
      ],
      note: '儲值和扣款由 DeepSeek 處理。驗證和測試都可能呼叫 API，請以官方帳單為準。',
    },
    'mobile-agent': {
      title: '用手機 Agent 籌辦一場讀書會',
      lead: '先讓 Agent 提出計畫，確定時間和所需資料後，再製作邀請函、流程和報名表。',
      alt: '在 Android 的成果清單中查看三份文件',
      steps: [
        [
          '在 Android 啟用 Agent',
          '到「{agent}」開啟「{assistantAskMode}」。新增對話選 Agent，使用支援工具呼叫的模型。',
        ],
        [
          '確認計畫',
          '選「{agentModePlan}」並送出下方要求。檢查活動長度和欄位，修改妥當後點「{agentApprovePlan}」。',
        ],
        [
          '追蹤工作',
          '在輸入框上方查看計畫。點開回覆中的步驟可看細節。遇到提問時，勾選答案再送出。',
        ],
        [
          '分享前打開檔案',
          '檢查邀請函的地點和時間、流程總時長及報名表欄位。先儲存原檔，再分享給參加者。',
        ],
      ],
      example:
        '週六下午四點在河畔書店辦一小時讀書會。請製作 HTML 邀請函、流程表和只收暱稱與書名的 CSV 報名表。先讓我看計畫。',
      note: 'Agent 預設關閉，一個任務可能呼叫模型多次。此範例不需要跨應用程式權限。只有任務需要 Python 或 Node.js 時才安裝執行環境。',
    },
  },
}
