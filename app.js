/* ==========================================================================
   app.js — 日語 CEFR 正式診斷與教學研究平台 (v2.0)
   功能模組：
   1. 繁中 (zh-TW) / 日語 (ja) 雙語即時切換（同步更新 <html lang>）
   2. CEFR 由來時間軸、四步驟互動導覽、A1–C2 日語 Can-Do 對照卡
   3. Google 學校信箱登入（GIS OAuth / 網域驗證）+ 本地帳號 + Gemini API 串接
   4. 30 題擴充核心題庫（A1–C2 各 5 題）＋ Fisher-Yates 亂序抽題與選項洗牌
      ＋ 可選 Gemini AI 動態生成新題（失敗時自動平滑退回核心題庫）
   5. 日語口說 Can-Do 實測（MediaRecorder 錄音 + Web Speech API 即時轉寫 + 4 維度量表）
   6. 改良版加權細分級演算法（A1.1–C2、作答一致性指標、筆試＋口說綜合權重）
   7. 正式報告列印（PDF）與教師管理後台（KPI、分佈圖、個別報告、CSV 匯出、系統設定）
   ========================================================================== */

(() => {
  "use strict";

  /* ------------------------------------------------------------------------
     1. 儲存鍵值與應用程式狀態
     ------------------------------------------------------------------------ */
  const STORAGE_KEYS = {
    USERS: "jp_cefr_users_v2",
    SESSION: "jp_cefr_session_v2",
    LANG: "jp_cefr_lang_v2",
    GEMINI_KEY: "jp_cefr_gemini_key_v2",
    GEMINI_MODEL: "jp_cefr_gemini_model_v2",
    SETTINGS: "jp_cefr_settings_v2"
  };

  const DEFAULT_SETTINGS = {
    googleClientId: "",
    allowedDomains: "", // 例："edu.tw, ac.jp"
    teacherPin: "teacher2026",
    writtenWeight: 0.6  // 筆試 60% : 口說 40%
  };

  const LEVEL_ORDER = ["A1", "A2", "B1", "B2", "C1", "C2"];
  const LEVEL_WEIGHTS = { A1: 1.0, A2: 1.2, B1: 1.4, B2: 1.6, C1: 1.8, C2: 2.0 };
  const GUEST_KEY = "guest@mcu.edu.tw";
  const GUEST_PASS = "guest001";
  const ADMIN_KEY = "admin";
  const ADMIN_EMAILS = ["admin", "liu@me.mcu.edu.tw"];
  const ADMIN_DEFAULT_PASS = "admin2026";

  function hashAdminPin(pin) {
    const input = `cefr_teacher_pin_v4::${String(pin || "")}`;
    let h1 = 0xdeadbeef ^ input.length;
    let h2 = 0x41c6ce57 ^ input.length;
    for (let i = 0; i < input.length; i++) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
  }

  function isGuestUser() {
    return state.currentUser === GUEST_KEY;
  }

  function isAdminUser() {
    return ADMIN_EMAILS.includes(String(state.currentUser || "").toLowerCase());
  }

  const state = {
    lang: localStorage.getItem(STORAGE_KEYS.LANG) === "ja" ? "ja" : "zh-TW",
    currentStep: 0,
    selectedLevel: "A1",
    currentUser: null,
    teacherUnlocked: false,
    geminiStatus: "offline", // offline | online | error
    quiz: {
      active: false,
      index: 0,
      questions: [],       // 本次亂序抽取並洗牌選項後的 18 題
      answers: [],         // 每題選到的洗牌後索引
      includeSpeaking: true,
      writtenEval: null
    },
    speaking: {
      recorder: null,
      chunks: [],
      recognition: null,
      isRecording: false,
      timerId: null,
      seconds: 0,
      audioUrl: null
    },
    lastResult: null
  };

  /* ------------------------------------------------------------------------
     2. 雙語字典 (zh-TW / ja)
     ------------------------------------------------------------------------ */
  const I18N = {
    "zh-TW": {
      pageTitle: "CEFR 日語能力正式診斷與教學研究平台 | 日本語CEFRガイド＆実測",
      brandTitle: "日本語 CEFR 導覽與實測",
      brandSubtitle: "日語教育研究用・正式評量平台",
      navOrigin: "由來與官網",
      navSteps: "認識步驟",
      navLevels: "A1–C2 指標",
      navTest: "綜合實測",
      navStudio: "短歌・俳句・寫作",
      navTeacher: "教師管理",
      headerLoginBtn: "尚未登入",
      heroEyebrow: "Common European Framework of Reference for Languages",
      heroTitle: "從零認識 CEFR，進行更貼近正式標準的日語綜合實測",
      heroDesc: "本平台專為日語學習者與日文研究所教學研究設計：整合歐洲理事會 CEFR 與日本 CEFR-J／JF Standard 官方基準、60 題校正核心題庫筆試、語音限定日語「口說 Can-Do」實測，以及 AI 互動短歌・俳句創作與段階式商業書信寫作演習。",
      heroBtnLearn: "CEFR 架構與官網導覽",
      heroBtnTest: "登入並參加綜合實測",
      heroBtnStudio: "短歌・俳句・日語寫作演習",
      heroBtnTeacher: "教師管理後台",
      heroPrivacy: "※ 本平台採銘傳大學信箱驗證（@me.mcu.edu.tw / @mail.mcu.edu.tw）；測驗與寫作成績將自動保存至您的個人帳號並同步雲端，供學習進度追蹤與教師檢視成效。",
      heroCardBadge: "六大能力階梯（含細分級）",
      miniC2: "精通・學術與高階母語級運用",
      miniC1: "流利・精準表達複雜專業議題",
      miniB2: "中高級・流暢討論抽象與專業主題",
      miniB1: "中級・獨立處理生活與工作情境",
      miniA2: "初級・簡單日常對話與資訊交換",
      miniA1: "入門・基礎問候與自我介紹",
      originTag: "PART 01 · ORIGIN & OFFICIAL RESOURCES",
      originTitle: "CEFR 的由來、官方權威網站與日本日語教育接軌",
      originSubtitle: "CEFR 不只是一套分級標準，更是推動「跨語言透明比較」與「以溝通行動為核心」的教育哲學。下方同時彙整歐洲理事會 CEFR 與日本 CEFR-J／JF 標準官方入口，方便查閱第一手文獻。",
      stepsTag: "PART 02 · STEP-BY-STEP GUIDE",
      stepsTitle: "四個步驟完整理解 CEFR 核心架構",
      stepsSubtitle: "請依序點擊以下四個步驟，建立完整的評量觀念後，即可進入正式風格的綜合實測。",
      btnPrevStep: "← 上一步",
      btnNextStep: "下一步 →",
      btnGoTestFromStep: "前往登入並開始實測 →",
      levelsTag: "PART 03 · LEVEL DESCRIPTORS",
      levelsTitle: "CEFR A1–C2 日語能力指標與 JLPT 參考對照",
      levelsSubtitle: "點擊任意級別，查看該級別的日語 Can-Do 具體表現、語言特徵，以及與 JLPT（日本語能力試驗）之參考對應。",
      jlptDisclaimer: "※ 學術備註：JLPT 主要評量「文字語彙・文法・讀解・聽解」（受容能力），而 CEFR 同時涵蓋「產出（說寫）」、「互動」與「仲介」能力，因此對照表僅供教學與研究參考。",
      assessTag: "PART 04 · STUDENT AUTH & CEFR ASSESSMENT",
      assessTitle: "銘傳大學學生登入 & 日語筆試＋口說 Can-Do 實測",
      assessSubtitle: "請使用銘傳大學 @me.mcu.edu.tw 或 @mail.mcu.edu.tw 帳號透過 Google 或 Email 登入；筆試自 60 題校正核心題庫與教師審核雲端題庫亂序抽題，口說則由 AI 依 CEFR Can-Do 四維度量表評分並自動存檔。",
      tabGoogle: "Google / Gemini 串接",
      tabLogin: "本地登入",
      tabRegister: "註冊本地帳號",
      googleNoteTitle: "關於學校 Gmail 帳號與 Gemini 串接說明",
      googleNoteBody: "純前端網頁若要使用真正的「Google 帳號登入按鈕」，需先由老師在「教師管理」填入 Google Cloud OAuth Client ID 並透過 localhost 或 HTTPS 開啟。學生登入學校信箱後，搭配本人的 Gemini API Key（Google AI Studio 申請），即可直接啟用 Gemini AI 口說評分與動態出題。",
      orUseSchoolEmail: "或以學校信箱快速登錄（本地原型模式）",
      labelSchoolEmail: "學校 Gmail / Google Workspace 信箱",
      labelUsername: "學號 / 帳號",
      labelDisplayName: "姓名 / 暱稱",
      labelBackground: "目前日語學習背景（研究記錄用）",
      bgUnder1: "學習未滿 1 年（入門）",
      bg1to3: "學習 1–3 年（初～中級）",
      bg3to5: "學習 3–5 年（中～高級）",
      bgOver5: "學習 5 年以上 / 日文系所",
      labelPassword: "密碼",
      btnSchoolLogin: "以學校信箱進入測驗",
      btnLogin: "登入並前往測驗",
      btnRegister: "建立本地帳號並登入",
      geminiPanelTitle: "Google Gemini API 串接設定",
      geminiPanelDesc: "填入個人／研究用 Gemini API Key（僅存於本機瀏覽器），即可啟用 AI 口說 Can-Do 評分與動態網路出題。未填入時仍可使用「本地 Can-Do 評估器」完整測試。",
      labelGeminiKey: "Gemini API Key（選填）",
      labelGeminiModel: "Gemini 模型",
      btnSaveGemini: "儲存設定",
      btnTestGemini: "測試連線",
      geminiStatusOffline: "目前狀態：未連線（使用本地核心題庫與離線評估）",
      statAccounts: "本機已註冊學生數",
      statRecords: "累計測驗次數",
      btnDemoAccount: "一鍵建立並登入示範學生帳號",
      btnExportCsv: "匯出紀錄 (CSV)",
      btnLogout: "登出帳號",
      quizIntroTitle: "日語 CEFR 正式綜合實測（筆試亂序 + 口說 Can-Do）",
      quizIntroDesc: "本實測包含兩大部分：(1) 筆試受容評量（每次測驗皆自 60 題校正核心題庫與教師審核雲端題庫進行亂序抽題與選項洗牌）；(2) 日語口說 Can-Do 產出評量（支援錄音、即時語音轉寫，並由 AI 依 CEFR 4 項 Can-Do 指標評分）。兩者合併後自動存檔並產出正式風格的細分級報告。",
      optIncludeSpeaking: "包含日語口說 Can-Do 實測（推薦・使結果更貼近正式 CEFR）",
      optUseGeminiQuestions: "嘗試透過 Gemini 動態從網路／AI 生成全新亂序題目（需已設定 API Key）",
      specCountVal: "18 題（亂序）",
      specCountLabel: "從擴充題庫分層隨機抽取",
      specSpeakVal: "1 題口說 Can-Do",
      specSpeakLabel: "四維度正式評分量表",
      specOutputVal: "細分級正式報告",
      specOutputLabel: "如 B1.1 / B1.2（支援列印）",
      btnStartQuiz: "開始日語 CEFR 綜合實測",
      btnQuizPrev: "← 上一題",
      btnQuizNext: "下一題 →",
      btnQuizSubmit: "前往口說 Can-Do / 提交評定",
      speakingStageTitle: "第二階段：日語口說 Can-Do 產出評量",
      speakingBadgeSkill: "口頭發表・互動",
      speakingTaskLabel: "本次口說任務（可切換題目難度）",
      btnStartRecord: "開始錄音並即時轉寫日語",
      btnStopRecord: "停止錄音",
      labelTranscript: "日語口說語音轉寫結果（禁止手動編輯，僅限使用麥克風語音轉文字）",
      rubricPreviewTitle: "口說評分標準（CEFR / JF Can-Do 四維度量表，滿分 20 分）",
      rubricDim1: "課題遂行 (Task)",
      rubricDim1Desc: "是否完整回應題目情境與 Can-Do 任務",
      rubricDim2: "流暢與連貫 (Fluency)",
      rubricDim2Desc: "段落銜接、論理展開與自然表達長度",
      rubricDim3: "語彙與文法 (Range)",
      rubricDim3Desc: "詞彙多樣性、句型複雜度與準確性",
      rubricDim4: "語用與敬語 (Register)",
      rubricDim4Desc: "對象意識、文體一致與配慮表現運用",
      btnSkipSpeaking: "略過口說，僅計算筆試成績",
      btnEvalSpeaking: "評分口說並產出正式 CEFR 報告",
      reportHeading: "CEFR 日語綜合能力診斷評估報告書",
      reportIdLabel: "報告編號",
      resultYourLevel: "本次綜合評定級別",
      kpiWritten: "筆試加權指數",
      kpiSpeaking: "口說 Can-Do",
      kpiConfidence: "作答一致性指標",
      kpiJlpt: "JLPT 參考範圍",
      btnRetake: "重新亂序測驗",
      btnPrintReport: "列印 / 另存正式報告 PDF",
      btnToggleReview: "展開 / 收合逐題詳解",
      breakdownTitle: "A1–C2 各級別答對率分析（筆試受容能力）",
      speakingResultTitle: "日語口說 Can-Do 四維度評分明細",
      reviewTitle: "逐題作答回顧與解析",
      historyTitle: "個人歷史測驗紀錄",
      btnClearHistory: "清除個人紀錄",
      thDate: "測驗日期時間",
      thLevel: "評定細分級",
      thScore: "筆試答對 / 加權",
      thSpeakScore: "口說 Can-Do",
      thDetail: "各級答對 (A1→C2)",
      teacherTag: "PART 05 · TEACHER MANAGEMENT VIEW",
      teacherTitle: "教師管理與研究統計檢視後台",
      teacherSubtitle: "檢視所有受測學生的 CEFR 分佈、個別筆試與口說 Can-Do 報告、匯出研究用 CSV，並設定 Google OAuth / 學校信箱網域。",
      teacherLockTitle: "進入教師管理檢視",
      teacherLockDesc: "請輸入教師管理密碼（預設密碼：teacher2026，登入後可於設定中更改）。",
      btnEnterTeacher: "解鎖教師檢視",
      tTabOverview: "班級統計與紀錄",
      tTabSettings: "系統 / OAuth 設定",
      btnLockTeacher: "鎖定後台",
      tKpiStudents: "註冊學生總數",
      tKpiTests: "總測驗筆數",
      tKpiAvg: "平均筆試加權分",
      tKpiSpeakRate: "口說完成率",
      tDistTitle: "班級 CEFR 級別分佈圖",
      tColStudent: "學生姓名 / 帳號",
      tColType: "登入方式",
      tColDate: "測驗時間",
      tColLevel: "細分級",
      tColWritten: "筆試加權",
      tColSpeaking: "口說 Can-Do",
      tColAction: "檢視",
      tSetTitle: "Google 學校帳號 OAuth 與測驗參數設定",
      tSetClientId: "Google OAuth 2.0 Client ID（選填，用於正式 Google 登入按鈕）",
      tSetDomain: "限制學校信箱網域（選填，逗號分隔，空白代表不限）",
      tSetPin: "更新教師管理密碼（空白則維持不變）",
      tSetWeight: "綜合評定時「筆試 : 口說」權重",
      btnSaveSettings: "儲存教師設定",
      studioTag: "PART 05 · JAPANESE CREATIVE & WRITING STUDIO",
      studioTitle: "日語表現演習：短歌・俳句小遊戲 & 段階式日語／商業書信寫作",
      studioSubtitle: "由 AI 每次即時生成不重複題目並提供專業批改與添削示範：從趣味的「短歌（5・7・5・7・7）」與「俳句（5・7・5）」切入，進階至「先看範例 → AI 改編新題 → 實戰寫作」五階段訓練（一般日常短文一路晉級至正式商業書信）。完成後自動上傳至雲端資料庫供教師查閱學習成效。",
      footerText: "CEFR 日語正式診斷與教學研究平台｜銘傳大學應用日語教學研究系統｜支援雲端自動存檔與 AI 口說 Can-Do 評量。",
      footerRef: "參考基準：Council of Europe CEFR (2001 / 2020 Companion Volume)、国際交流基金 JF日本語教育スタンダード、文化庁「日本語教育の参照枠」。",
      // 動態文字
      errEmpty: "請填寫所有必填欄位。",
      errUserExists: "此帳號已存在於本機，請更換帳號或直接登入。",
      errShortPass: "密碼長度至少需要 4 個字元。",
      errInvalidLogin: "帳號或密碼錯誤，請再確認。",
      errDomain: (domains) => `僅限允許的學校信箱網域：${domains}`,
      noHistory: "目前尚無測驗紀錄，完成測驗後會自動保存於此。",
      confirmClear: "確定要清除目前登入帳號的所有歷史測驗紀錄嗎？",
      noCsvData: "本機目前尚無任何測驗紀錄可供匯出。",
      notTestedYet: "尚未測驗",
      accountLabel: "帳號",
      latestLevelLabel: "最新評定級別",
      yourChoice: "你的作答",
      correctChoice: "正確答案",
      explanationLabel: "解析",
      correctBadge: "✔ 答對",
      wrongBadge: "✘ 答錯",
      questionCounter: (cur, total) => `第 ${cur} / ${total} 題`,
      scoreSummary: (c, t, p, w) => `筆試答對 ${c} / ${t} 題（原始正確率 ${p}%｜難度加權 ${w}%）`
    },
    ja: {
      pageTitle: "日本語CEFR公式診断＆教育研究プラットフォーム | CEFR 日語實測",
      brandTitle: "日本語 CEFR ガイド＆実測",
      brandSubtitle: "日本語教育研究用・正式評価プラットフォーム",
      navOrigin: "由来・公式サイト",
      navSteps: "4ステップ",
      navLevels: "A1–C2 指標",
      navTest: "総合実測",
      navStudio: "短歌・俳句・作文",
      navTeacher: "教員管理",
      headerLoginBtn: "未ログイン",
      heroEyebrow: "Common European Framework of Reference for Languages",
      heroTitle: "CEFRを体系的に理解し、より実践的な日本語総合診断を行う",
      heroDesc: "日本語学習者および大学院教育研究向けに設計された診断プラットフォームです。欧州評議会CEFR・CEFR-J・JFスタンダード公式資料、検証済み60問筆記テスト、音声限定スピーキングCan-Do、さらにAI出題の短歌・俳句・段階式ビジネス文書ライティングを備えています。",
      heroBtnLearn: "CEFR構造・公式資料",
      heroBtnTest: "ログインして実測へ",
      heroBtnStudio: "短歌・俳句・作文演習へ",
      heroBtnTeacher: "教員管理画面",
      heroPrivacy: "※ 本プラットフォームは銘伝大学メール認証（@me.mcu.edu.tw / @mail.mcu.edu.tw）専用です。診断・作文結果はアカウントへ自動保存され、教員が確認できます。",
      heroCardBadge: "6段階・細分化レベル尺度",
      miniC2: "熟達・学術的かつ高度な運用力",
      miniC1: "流暢・複雑な専門内容を的確に表現",
      miniB2: "中上級・抽象的話題を円滑に議論",
      miniB1: "中級・日常や職場の場面に自立対応",
      miniA2: "初級・身近な話題での簡単なやり取り",
      miniA1: "入門・基本的な挨拶と自己紹介",
      originTag: "PART 01 · ORIGIN & OFFICIAL RESOURCES",
      originTitle: "CEFRの由来・公式基準サイトと日本の日本語教育",
      originSubtitle: "CEFRは「行動中心アプローチ」と「複言語主義」に基づく共通枠組みです。欧州評議会CEFRおよび日本発のCEFR-J・JFスタンダード公式サイトも下記から直接参照できます。",
      stepsTag: "PART 02 · STEP-BY-STEP GUIDE",
      stepsTitle: "4つのステップで理解するCEFRの基本構造",
      stepsSubtitle: "順番にステップを読み進め、評価の枠組みを理解してから総合実測テストに進みましょう。",
      btnPrevStep: "← 前のステップ",
      btnNextStep: "次のステップ →",
      btnGoTestFromStep: "ログイン・実測セクションへ →",
      levelsTag: "PART 03 · LEVEL DESCRIPTORS",
      levelsTitle: "CEFR A1–C2 日本語Can-Do指標とJLPT参考対照",
      levelsSubtitle: "各レベルをクリックすると、具体的な日本語Can-Do記述およびJLPTとの参考目安を確認できます。",
      jlptDisclaimer: "※ 研究上の留意点：JLPTは主に受容能力を測定するのに対し、CEFRは産出・やり取り・仲介を含むため、対応関係は参考目安です。",
      assessTag: "PART 04 · STUDENT AUTH & CEFR ASSESSMENT",
      assessTitle: "銘伝大学学生ログイン＆日本語筆記＋口頭Can-Do実測",
      assessSubtitle: "銘伝大学 @me.mcu.edu.tw または @mail.mcu.edu.tw アカウントでGoogle／Emailログインしてください。筆記は検証済み60問コアバンクと教員承認問題からシャッフル出題し、口頭はAIがCEFR Can-Do 4観点で採点・自動保存します。",
      tabGoogle: "Google / Gemini連携",
      tabLogin: "ローカルログイン",
      tabRegister: "ローカル新規登録",
      googleNoteTitle: "学校GmailアカウントとGemini連携について",
      googleNoteBody: "正式な「Googleでログイン」ボタンを利用するには、教員管理画面でGoogle Cloud OAuth Client IDを設定し、localhostまたはHTTPS環境で開いてください。Gemini APIキーを設定すると、AIによる口頭Can-Do採点と動的出題が有効になります。",
      orUseSchoolEmail: "または学校メールで簡易ログイン（ローカル検証用）",
      labelSchoolEmail: "学校 Gmail / Google Workspace メール",
      labelUsername: "学籍番号 / アカウントID",
      labelDisplayName: "氏名 / ニックネーム",
      labelBackground: "日本語学習歴（研究記録用）",
      bgUnder1: "学習1年未満（入門）",
      bg1to3: "学習1〜3年（初〜中級）",
      bg3to5: "学習3〜5年（中〜上級）",
      bgOver5: "学習5年以上 / 日本語専攻・大学院",
      labelPassword: "パスワード",
      btnSchoolLogin: "学校メールでテストへ進む",
      btnLogin: "ログインしてテストへ",
      btnRegister: "ローカルアカウント作成＆ログイン",
      geminiPanelTitle: "Google Gemini API 連携設定",
      geminiPanelDesc: "研究・個人用のGemini APIキー（ブラウザ内のみ保存）を入力するとAI採点・動的出題が有効になります。未入力時はローカルCan-Do評価器で動作します。",
      labelGeminiKey: "Gemini API Key（任意）",
      labelGeminiModel: "Gemini モデル",
      btnSaveGemini: "設定を保存",
      btnTestGemini: "接続テスト",
      geminiStatusOffline: "現在の状態：未接続（コア問題バンク＆ローカル評価を使用）",
      statAccounts: "登録済み学習者数",
      statRecords: "累計受験回数",
      btnDemoAccount: "デモ用学生アカウントを自動作成してログイン",
      btnExportCsv: "記録をCSV出力",
      btnLogout: "ログアウト",
      quizIntroTitle: "日本語 CEFR 総合診断テスト（シャッフル筆記＋口頭Can-Do）",
      quizIntroDesc: "本診断は(1) 検証済み60問コアバンクと教員承認クラウド問題から毎回シャッフル出題される筆記テストと、(2) マイク録音・音声文字起こし対応の日本語口頭Can-Do AI評価の2部構成で、細分化レベル報告書を自動保存します。",
      optIncludeSpeaking: "日本語口頭（スピーキング）Can-Do評価を含める（推奨）",
      optUseGeminiQuestions: "Gemini AIによる新規シャッフル出題を試行する（APIキー必須）",
      specCountVal: "18問（乱序）",
      specCountLabel: "拡張バンクから層化抽出",
      specSpeakVal: "口頭1課題",
      specSpeakLabel: "Can-Do 4観点ルーブリック",
      specOutputVal: "細分化報告書",
      specOutputLabel: "B1.1 / B1.2 等（印刷対応）",
      btnStartQuiz: "日本語CEFR総合実測を開始",
      btnQuizPrev: "← 前の問題",
      btnQuizNext: "次の問題 →",
      btnQuizSubmit: "口頭Can-Do / 判定へ進む",
      speakingStageTitle: "第2部：日本語口頭（スピーキング）Can-Do 評価",
      speakingBadgeSkill: "口頭発表・やり取り",
      speakingTaskLabel: "口頭課題（難易度を変更可能）",
      btnStartRecord: "録音＆日本語音声認識を開始",
      btnStopRecord: "録音停止",
      labelTranscript: "日本語スピーキング音声文字起こし（手動編集不可・音声認識のみ対応）",
      rubricPreviewTitle: "口頭評価基準（CEFR / JF Can-Do 4観点・20点満点）",
      rubricDim1: "課題遂行 (Task)",
      rubricDim1Desc: "課題とCan-Do目標を十分に達成しているか",
      rubricDim2: "流暢さ・結束性 (Fluency)",
      rubricDim2Desc: "論理展開・接続表現と自然な発話量",
      rubricDim3: "語彙・文法 (Range)",
      rubricDim3Desc: "語彙の多様性・構文の複雑さと正確さ",
      rubricDim4: "語用・敬語 (Register)",
      rubricDim4Desc: "相手意識・文体統一と配慮表現",
      btnSkipSpeaking: "口頭をスキップして筆記のみ判定",
      btnEvalSpeaking: "口頭を採点して正式報告書を生成",
      reportHeading: "CEFR 日本語総合能力診断評価報告書",
      reportIdLabel: "報告書番号",
      resultYourLevel: "今回の総合判定レベル",
      kpiWritten: "筆記加重指数",
      kpiSpeaking: "口頭 Can-Do",
      kpiConfidence: "回答一貫性指標",
      kpiJlpt: "JLPT 参考範囲",
      btnRetake: "再受験（新規シャッフル）",
      btnPrintReport: "正式報告書を印刷 / PDF保存",
      btnToggleReview: "全問の解答・解説を表示 / 非表示",
      breakdownTitle: "A1–C2 レベル別正答率分析（筆記受容能力）",
      speakingResultTitle: "日本語口頭 Can-Do 4観点採点結果",
      reviewTitle: "問題別の解答振り返りと解説",
      historyTitle: "個人の受験履歴",
      btnClearHistory: "自分の履歴を削除",
      thDate: "受験日時",
      thLevel: "判定細分級",
      thScore: "筆記正答 / 加重",
      thSpeakScore: "口頭 Can-Do",
      thDetail: "レベル別正答 (A1→C2)",
      teacherTag: "PART 05 · TEACHER MANAGEMENT VIEW",
      teacherTitle: "教員管理・研究統計ビュー",
      teacherSubtitle: "全受験者のCEFR分布、個別レポート（口頭文字起こし含む）、CSV一括出力、Google OAuth設定を管理します。",
      teacherLockTitle: "教員管理画面へアクセス",
      teacherLockDesc: "教員用パスワードを入力してください（初期パスワード：teacher2026）。",
      btnEnterTeacher: "ロック解除",
      tTabOverview: "クラス統計・履歴",
      tTabSettings: "システム / OAuth設定",
      btnLockTeacher: "画面をロック",
      tKpiStudents: "登録学習者数",
      tKpiTests: "総受験回数",
      tKpiAvg: "平均筆記加重点",
      tKpiSpeakRate: "口頭受験率",
      tDistTitle: "クラス CEFR レベル分布",
      tColStudent: "氏名 / ID",
      tColType: "ログイン種別",
      tColDate: "受験日時",
      tColLevel: "細分級",
      tColWritten: "筆記加重",
      tColSpeaking: "口頭 Can-Do",
      tColAction: "詳細",
      tSetTitle: "Google OAuth・評価パラメータ設定",
      tSetClientId: "Google OAuth 2.0 Client ID（任意）",
      tSetDomain: "許可する学校メールドメイン（カンマ区切り・空欄で制限なし）",
      tSetPin: "新しい教員パスワード（空欄で変更なし）",
      tSetWeight: "総合判定の「筆記：口頭」重み配分",
      btnSaveSettings: "設定を保存",
      studioTag: "PART 05 · JAPANESE CREATIVE & WRITING STUDIO",
      studioTitle: "日本語表現演習：短歌・俳句ゲーム＆段階式作文・ビジネス文書",
      studioSubtitle: "AIが毎回新しいお題を生成し、添削・採点を行います。短歌（5・7・5・7・7）や俳句（5・7・5）から、モデル例文を学んでAIアレンジ課題に挑戦する段階式ライティング（日常短文〜正式ビジネス書簡）まで対応し、提出結果は自動でクラウド保存されます。",
      footerText: "日本語CEFR公式診断＆教育研究プラットフォーム｜銘伝大学 日本語教育研究システム｜クラウド自動保存＆AI口頭Can-Do評価対応",
      footerRef: "参照文献：Council of Europe CEFR (2001 / 2020 Companion Volume)、国際交流基金 JF日本語教育スタンダード、文化庁「日本語教育の参照枠」。",
      errEmpty: "すべての必須項目を入力してください。",
      errUserExists: "このアカウントIDは既に登録されています。",
      errShortPass: "パスワードは4文字以上で設定してください。",
      errInvalidLogin: "アカウントIDまたはパスワードが正しくありません。",
      errDomain: (domains) => `許可されている学校メールドメインのみ利用できます：${domains}`,
      noHistory: "まだ受験履歴がありません。",
      confirmClear: "現在のアカウントの履歴をすべて削除しますか？",
      noCsvData: "出力できる受験記録がありません。",
      notTestedYet: "未受験",
      accountLabel: "ID",
      latestLevelLabel: "最新判定レベル",
      yourChoice: "あなたの回答",
      correctChoice: "正解",
      explanationLabel: "解説",
      correctBadge: "✔ 正解",
      wrongBadge: "✘ 不正解",
      questionCounter: (cur, total) => `第 ${cur} / ${total} 問`,
      scoreSummary: (c, t, p, w) => `筆記正答 ${c} / ${t} 問（正答率 ${p}%｜難易度加重 ${w}%）`
    }
  };

  /* ------------------------------------------------------------------------
     3. 時間軸、四步驟、級別對照資料（精簡清晰）
     ------------------------------------------------------------------------ */
  const TIMELINE_DATA = [
    {
      year: "1970s–1990s", highlight: false,
      "zh-TW": { title: "歐洲理事會與「門檻級別」構想", desc: "歐洲理事會為促進跨國交流，研發共同語言目標「Threshold Level（門檻級別）」，倡導複語言主義。" },
      ja: { title: "欧州評議会と「スレショルド・レベル」", desc: "欧州内の相互理解を促すため「Threshold Level」を開発し、複言語主義の基盤が築かれました。" }
    },
    {
      year: "2001", highlight: true,
      "zh-TW": { title: "CEFR 正式出版：六級架構確立", desc: "發表《歐洲語言共同參考架構》，確立 A1–C2 六級與「行動導向教學法」，成為全球語言教育共通標準。" },
      ja: { title: "CEFR 正式刊行：A1〜C2確立", desc: "『ヨーロッパ言語共通参照枠（CEFR）』を発表し、6段階尺度と行動中心アプローチが世界標準となりました。" }
    },
    {
      year: "2010", highlight: true,
      "zh-TW": { title: "JF 日本語教育スタンダード發表", desc: "國際交流基金以 CEFR 理念為核心建置日語專屬 Can-Do 指標庫，開啟 CEFR 本土化教學應用。" },
      ja: { title: "JF日本語教育スタンダード公表", desc: "国際交流基金が日本語教育に特化したCan-Doリストを整備し、国内外の現場に普及しました。" }
    },
    {
      year: "2020", highlight: false,
      "zh-TW": { title: "CEFR 增補版（Companion Volume）", desc: "強化「仲介（Mediation）」「線上互動」與 Pre-A1 記述，取代舊有的母語者迷思。" },
      ja: { title: "CEFR 補遺版（Companion Volume）", desc: "仲介・オンライン対話・Pre-A1の記述が拡充され、複言語・複文化主義が明確化されました。" }
    },
    {
      year: "2021–2025", highlight: true,
      "zh-TW": { title: "「日本語教育の参照枠」與 JLPT 標示接軌", desc: "日本文化廳訂定「日本語教育の参照枠」，JLPT 亦於 2025 年起加註 CEFR 參考級別，全面國際接軌。" },
      ja: { title: "「日本語教育の参照枠」とJLPT併記", desc: "文化庁が参照枠を公表し、JLPTも2025年よりCEFRレベル参考表示を導入しました。" }
    }
  ];

  const STEPS_DATA = [
    {
      "zh-TW": {
        tabTitle: "核心理念：Can-Do",
        title: "步驟 1：從「背多少知識」轉向「能用語言做什麼」",
        lead: "CEFR 強調行動導向（Action-oriented approach），以正面的 Can-Do 記述句評估學習者在真實社會情境中的任務完成力。",
        cards: [
          { title: "Can-Do 敘述句", body: "用「能用日語點餐、說明研究架構」來呈現實際能力，而非只計算扣分。" },
          { title: "複語言主義", body: "重視整合個人既有所有語言資源的能力，不追求虛幻的完美母語化。" },
          { title: "跨測驗透明比較", body: "讓 JLPT、大學課程與口說實測能對應到同一把客觀量尺。" }
        ]
      },
      ja: {
        tabTitle: "基本理念：Can-Do",
        title: "ステップ 1：「知識の量」から「何ができるか」へ",
        lead: "行動中心アプローチに基づき、実社会の課題を遂行できる力を肯定的なCan-Do記述文で評価します。",
        cards: [
          { title: "Can-Do記述文", body: "「レストランで注文できる」「研究背景を説明できる」のように具体的に示します。" },
          { title: "複言語主義", body: "部分的・非対称的な言語資源も文脈に応じて動員する力を重視します。" },
          { title: "国際比較と透明性", body: "異なる試験や教育機関の間で到達度を共有できます。" }
        ]
      }
    },
    {
      "zh-TW": {
        tabTitle: "三大階段與細分級",
        title: "步驟 2：A / B / C 三大群組與細分級（如 B1.1 / B1.2）",
        lead: "正式教學與診斷常在六大級別內進一步區分為「下（.1）」與「上（.2）」，讓進步追蹤更精確。",
        cards: [
          { title: "A：基礎（A1.1–A2.2）", body: "生活生存需求、自我介紹、日常購物與簡單資訊交換。" },
          { title: "B：獨立（B1.1–B2.2）", body: "獨立處理留學與職場情境、參與研討並提出理由論證。" },
          { title: "C：熟練（C1.1–C2）", body: "學術論文寫作、批判精讀與高階敬語／文體統御。" }
        ]
      },
      ja: {
        tabTitle: "3群・細分化レベル",
        title: "ステップ 2：A・B・C の3大区分と細分化（B1.1 / B1.2等）",
        lead: "より精密なレベル判定では、各段階をさらに下位（.1）・上位（.2）に分けて成長を追跡します。",
        cards: [
          { title: "A：基礎（A1.1–A2.2）", body: "身近な日常場面での挨拶・買い物・簡単なやり取り。" },
          { title: "B：自立（B1.1–B2.2）", body: "留学・職場で自立して議論し、意見を論理的に説明。" },
          { title: "C：熟達（C1.1–C2）", body: "学術論文執筆・批判的読解・精緻な文体統御。" }
        ]
      }
    },
    {
      "zh-TW": {
        tabTitle: "四大語言活動",
        title: "步驟 3：受容・產出・互動・仲介",
        lead: "這也是本平台 v2.0 加入「日語口說 Can-Do 實測」的核心原因——只測讀寫選擇題無法完整反映 CEFR 能力。",
        cards: [
          { title: "1. 受容 (Reception)", body: "聽解與讀解：由本次 18 題亂序筆試題組測量。" },
          { title: "2. 產出 (Production)", body: "口頭發表與書寫：由本次日語口說 Can-Do 任務測量。" },
          { title: "3. 互動 (Interaction)", body: "對象意識、敬語策略與配慮表現：納入筆試語用題與口說量表。" },
          { title: "4. 仲介 (Mediation)", body: "跨語言與跨文化摘要協調，屬高階 CEFR 核心指標。" }
        ]
      },
      ja: {
        tabTitle: "4つの言語活動",
        title: "ステップ 3：受容・産出・やり取り・仲介",
        lead: "v2.0で「日本語スピーキングCan-Do」を追加したのは、筆記だけでは測れない産出・やり取り能力を統合評価するためです。",
        cards: [
          { title: "1. 受容 (Reception)", body: "聞く・読む：今回の18問シャッフル筆記テストで測定。" },
          { title: "2. 産出 (Production)", body: "話す・書く：口頭Can-Doタスクの録音・発話で測定。" },
          { title: "3. やり取り (Interaction)", body: "敬語・配慮表現・相手意識を筆記と口頭の両面で評価。" },
          { title: "4. 仲介 (Mediation)", body: "要約や異文化間の橋渡しなど高度な応用力。" }
        ]
      }
    },
    {
      "zh-TW": {
        tabTitle: "進入綜合實測",
        title: "步驟 4：結合筆試與口說，取得正式風格細分級報告",
        lead: "登入後即可開始綜合測驗。系統會將筆試難度加權分數與口說 Can-Do 四維度分數合併，並提供可列印的診斷報告。",
        cards: [
          { title: "亂序與動態題庫", body: "每次測驗隨機抽題並洗牌選項，亦可串接 Gemini 生成全新題目。" },
          { title: "口說即時辨識", body: "支援瀏覽器麥克風錄音與日語語音轉寫，交由 Gemini 或本地規則評分。" },
          { title: "教師管理檢視", body: "所有受測結果會同步彙整於教師後台，支援篩選、檢視與 CSV 匯出。" }
        ]
      },
      ja: {
        tabTitle: "総合実測へ",
        title: "ステップ 4：筆記＋口頭で細分化CEFR報告書を取得",
        lead: "ログイン後、シャッフル筆記テストと口頭Can-Do課題を受験し、印刷可能な診断報告書を生成できます。",
        cards: [
          { title: "乱序＆動的出題", body: "毎回問題と選択肢をシャッフル。Gemini APIによる新規生成にも対応。" },
          { title: "音声録音＆文字起こし", body: "ブラウザ上で日本語発話を録音・認識し、Can-Do 4観点で採点。" },
          { title: "教員管理ビュー", body: "クラス分布・個別レポート・CSV一括出力に対応。" }
        ]
      }
    }
  ];

  const LEVEL_DATA = {
    A1: {
      jlpt: "JLPT 參考：約 N5", jlptJa: "JLPT目安：N5 相当",
      "zh-TW": { short: "入門", title: "A1 — 基礎使用者（入門）", summary: "能理解並使用最基本的日常用語，完成問候、自我介紹與簡單購物。", listenRead: "能讀懂告示、菜單與時間數字。", speakWrite: "能以ます形簡單介紹自己與住處。", interaction: "對方慢速配合時可進行簡單問答。", focus: "假名、基本助詞、ます形、寒暄表現。" },
      ja: { short: "入門", title: "A1 — 基礎段階（入門）", summary: "基本的な日常表現を理解し、挨拶・自己紹介・買い物ができます。", listenRead: "掲示板やメニューの短い語句を読める。", speakWrite: "ます形で簡単な自己紹介ができる。", interaction: "ゆっくり話されれば簡単なやり取りができる。", focus: "かな、基本助詞、ます形、定型挨拶。" }
    },
    A2: {
      jlpt: "JLPT 參考：約 N4", jlptJa: "JLPT目安：N4 相当",
      "zh-TW": { short: "初級", title: "A2 — 基礎使用者（初級）", summary: "能就生活、交通、學校與購物等熟悉話題交換簡短資訊。", listenRead: "能讀懂簡短郵件與通知重點。", speakWrite: "能描述過去經驗、計畫與簡單理由。", interaction: "能邀約朋友、改約時間並詢問地點。", focus: "て形・た形、基本接續（ので・たら）。" },
      ja: { short: "初級", title: "A2 — 基礎段階（初級）", summary: "身近な話題について簡単な情報交換ができます。", listenRead: "短いメールや案内文の要点を読める。", speakWrite: "経験や予定、簡単な理由を説明できる。", interaction: "友人を誘う、待ち合わせを調整できる。", focus: "動詞活用、基本接続表現、普通体基礎。" }
    },
    B1: {
      jlpt: "JLPT 參考：約 N3–N2 基礎", jlptJa: "JLPT目安：N3〜N2基礎",
      "zh-TW": { short: "中級", title: "B1 — 獨立使用者（中級）", summary: "能獨立應對留學、旅行與一般職場情境，並陳述意見與理由。", listenRead: "能抓出新聞簡訊與說明文的核心論點。", speakWrite: "能撰寫連貫短文表達經驗與想法。", interaction: "開始於職場或對師長運用基本敬語。", focus: "被動・使役、條件句、基礎敬語。" },
      ja: { short: "中級", title: "B1 — 自立段階（中級）", summary: "標準的な日本語の要点を理解し、大抵の場面に自立対応できます。", listenRead: "身近な記事や説明文の要旨を把握できる。", speakWrite: "経験や意見を理由とともに説明できる。", interaction: "目上の人へ基本敬語を使い始められる。", focus: "受身・使役・条件表現、基本敬語。" }
    },
    B2: {
      jlpt: "JLPT 參考：約 N2–N1 基礎", jlptJa: "JLPT目安：N2〜N1基礎",
      "zh-TW": { short: "中高級", title: "B2 — 獨立使用者（中高級）", summary: "能理解複雜與抽象文章主旨，流暢參與討論並分析優缺點。", listenRead: "能讀懂社論、專題報導與大學講義。", speakWrite: "能撰寫正式商務郵件與大學報告。", interaction: "能妥善運用緩衝語與職場敬語委婉拒絕。", focus: "論説讀解、文體切換、配慮表現。" },
      ja: { short: "中上級", title: "B2 — 自立段階（中上級）", summary: "抽象的な文章を理解し、専門議論や自然な対話ができます。", listenRead: "社説や大学の講義内容を理解できる。", speakWrite: "利点・欠点を挙げてレポートが書ける。", interaction: "クッション言葉と敬語で丁重に断れる。", focus: "論説読解、文体差、配慮表現。" }
    },
    C1: {
      jlpt: "JLPT 參考：約 N1 高分以上", jlptJa: "JLPT目安：N1高得点相当",
      "zh-TW": { short: "流利", title: "C1 — 熟練使用者（流利）", summary: "能精準理解長篇高難度學術文本與隱含語氣，表達流暢自然。", listenRead: "能精讀研究所論文與政策文獻。", speakWrite: "能撰寫結構嚴謹的學術報告。", interaction: "能依場合精細調整語氣與禮貌策略。", focus: "學術日語、高階書面語、批判閱讀。" },
      ja: { short: "上級", title: "C1 — 熟達段階（上級）", summary: "長い難解な文章の含意を汲み取り、流暢・的確に表現できます。", listenRead: "大学院レベルの論文を精読できる。", speakWrite: "論理構成の整った学術論文を書ける。", interaction: "場面に応じた洗練された言語行動ができる。", focus: "学術日本語、高度構文、批判的読解。" }
    },
    C2: {
      jlpt: "JLPT 參考：超越 N1（精通）", jlptJa: "JLPT目安：N1を超える熟達",
      "zh-TW": { short: "精通", title: "C2 — 熟練使用者（精通）", summary: "能整合多重資訊來源，在最複雜情境下精準區分細微語意差異。", listenRead: "能解讀深層文化隱喻與跨領域學術論戰。", speakWrite: "能以克制精鍊的文體撰寫審查級論文。", interaction: "能主持高階研討並進行即時跨語仲介。", focus: "文體完全統御、學術克制 (Hedging)、仲介力。" },
      ja: { short: "熟達", title: "C2 — 熟達段階（熟達）", summary: "ほぼすべての日本語を理解し、微細な意味の違いを自在に表現できます。", listenRead: "暗喩や皮肉、高度理論書を正確に理解できる。", speakWrite: "抑制の効いた洗練された学術文体で執筆できる。", interaction: "高度な議論の司会や複言語仲介ができる。", focus: "文体統御、学術的厳密さ、仲介力。" }
    }
  };

  /* ------------------------------------------------------------------------
     4. 擴充核心題庫（30 題：A1–C2 各 5 題；每次測驗每級亂序抽 3 題共 18 題）
     ------------------------------------------------------------------------ */
  const QUESTION_BANK = [
    // ---- A1 (5 題) ----
    { id: "A1-1", level: "A1", skill: { "zh-TW": "語彙・表現", ja: "語彙・表現" }, canDo: { "zh-TW": "Can-Do (A1)：能在咖啡廳使用基本禮貌表現點餐。", ja: "Can-Do (A1)：店で基本表現を使って注文できる。" },
      prompt: "店でコーヒーを買います。店員になんと言いますか。\n「すみません、コーヒーをひとつ＿＿＿＿。」", options: ["おねがいします", "いただきます", "おかえりなさい", "いってきます"], answer: 0,
      explanation: { "zh-TW": "點餐或拜託對方時使用「おねがいします」。", ja: "注文や依頼をするときは「おねがいします」を使います。" } },
    { id: "A1-2", level: "A1", skill: { "zh-TW": "文法・機能", ja: "文法・機能" }, canDo: { "zh-TW": "Can-Do (A1)：能用基礎助詞表達具體時間點。", ja: "Can-Do (A1)：基本助詞で時刻を表現できる。" },
      prompt: "「まいにち 7時＿＿＿＿ 起きます。」", options: ["に", "を", "で", "へ"], answer: 0,
      explanation: { "zh-TW": "動作發生的具體時間點使用助詞「に」。", ja: "具体的な時刻には助詞「に」を使います。" } },
    { id: "A1-3", level: "A1", skill: { "zh-TW": "読解・告示", ja: "読解・掲示" }, canDo: { "zh-TW": "Can-Do (A1)：能讀懂圖書館休館日與開放時間。", ja: "Can-Do (A1)：休館日や開館時間を読み取れる。" },
      prompt: "【図書館のおしらせ】休み：月曜日／開館：9:00〜18:00\nいつ行くことができますか。", options: ["火曜日の14時", "月曜日の10時", "水曜日の20時", "木曜日の8時"], answer: 0,
      explanation: { "zh-TW": "週一休館且開放時間 9:00–18:00，僅「週二 14 時」可利用。", ja: "月曜日は休館、9〜18時が開館なので火曜日14時のみ利用可能です。" } },
    { id: "A1-4", level: "A1", skill: { "zh-TW": "語彙・場所", ja: "語彙・場所" }, canDo: { "zh-TW": "Can-Do (A1)：能表達在特定地點進行動作。", ja: "Can-Do (A1)：動作を行う場所を表現できる。" },
      prompt: "「わたしは 図書館＿＿＿＿ 日本語を べんきょうします。」", options: ["で", "に", "へ", "を"], answer: 0,
      explanation: { "zh-TW": "動作發生的場所使用助詞「で」。", ja: "動作を行う場所には助詞「で」を用います。" } },
    { id: "A1-5", level: "A1", skill: { "zh-TW": "やり取り・挨拶", ja: "やり取り・挨拶" }, canDo: { "zh-TW": "Can-Do (A1)：能向初次見面的人進行標準自我介紹。", ja: "Can-Do (A1)：初対面の人に基本的な挨拶ができる。" },
      prompt: "はじめて 会った 人に なんと言いますか。", options: ["はじめまして、よろしくおねがいします。", "おやすみなさい。", "ごちそうさまでした。", "ただいま。"], answer: 0,
      explanation: { "zh-TW": "初次見面使用「はじめまして、よろしくおねがいします」。", ja: "初対面の挨拶は「はじめまして、よろしくおねがいします」です。" } },

    // ---- A2 (5 題) ----
    { id: "A2-1", level: "A2", skill: { "zh-TW": "やり取り・語用", ja: "やり取り・語用" }, canDo: { "zh-TW": "Can-Do (A2)：能自然地邀請朋友一起參加活動。", ja: "Can-Do (A2)：身近な相手を自然に誘える。" },
      prompt: "友達を映画に誘います。もっとも自然な言い方はどれですか。", options: ["日曜日、いっしょに映画を見ませんか。", "日曜日、いっしょに映画を見てください。", "日曜日、映画を見たことがあります。", "日曜日、映画を見なければなりません。"], answer: 0,
      explanation: { "zh-TW": "「〜ませんか」是最自然禮貌的邀請句型。", ja: "誘うときは「〜ませんか」が最も自然です。" } },
    { id: "A2-2", level: "A2", skill: { "zh-TW": "文法・理由", ja: "文法・理由" }, canDo: { "zh-TW": "Can-Do (A2)：能說明日常請假的原因與結果。", ja: "Can-Do (A2)：日常的な理由を簡潔に説明できる。" },
      prompt: "「昨日は熱があった＿＿＿＿、学校を休みました。」", options: ["ので", "のに", "ても", "ながら"], answer: 0,
      explanation: { "zh-TW": "「ので」表示客觀原因；「のに」「ても」為逆接。", ja: "客観的な原因・理由を表す「ので」が適切です。" } },
    { id: "A2-3", level: "A2", skill: { "zh-TW": "読解・通知", ja: "読解・通知" }, canDo: { "zh-TW": "Can-Do (A2)：能理解時間與地點變更的簡短郵件。", ja: "Can-Do (A2)：予定変更メールの要点を理解できる。" },
      prompt: "「田中さん、明日の会議は午後2時から3時に変更になりました。場所は変わらず302号室です。」\n正しいものはどれですか。", options: ["会議は午後3時に302号室で行われる。", "会議の場所が変わった。", "会議は午後2時から始まる。", "会議は中止になった。"], answer: 0,
      explanation: { "zh-TW": "時間改為 3 點，地點「変わらず」仍是 302 號室。", ja: "時刻のみ3時に変更され、場所は302号室のままです。" } },
    { id: "A2-4", level: "A2", skill: { "zh-TW": "文法・許可", ja: "文法・許可" }, canDo: { "zh-TW": "Can-Do (A2)：能在教室或設施禮貌徵求許可。", ja: "Can-Do (A2)：丁寧に許可を求めることができる。" },
      prompt: "先生に質問があります。写真を撮ってもいいか聞きます。\n「すみません、ここを写真で＿＿＿＿いいですか。」", options: ["撮っても", "撮ってから", "撮るまえに", "撮らないで"], answer: 0,
      explanation: { "zh-TW": "詢問許可使用「〜てもいいですか」。", ja: "許可を求める表現は「〜てもいいですか」です。" } },
    { id: "A2-5", level: "A2", skill: { "zh-TW": "語彙・比較", ja: "語彙・比較" }, canDo: { "zh-TW": "Can-Do (A2)：能比較兩種交通方式或物品。", ja: "Can-Do (A2)：二つのものを比較できる。" },
      prompt: "「電車はバス＿＿＿＿速いです。」", options: ["より", "ほど", "から", "まで"], answer: 0,
      explanation: { "zh-TW": "「A は B より〜」表示「A 比 B 更〜」。", ja: "比較を表す「AはBより〜」の構文です。" } },

    // ---- B1 (5 題) ----
    { id: "B1-1", level: "B1", skill: { "zh-TW": "やり取り・敬語", ja: "やり取り・敬語" }, canDo: { "zh-TW": "Can-Do (B1)：能在職場用基本敬語請上司確認資料。", ja: "Can-Do (B1)：職場で基本敬語を用いて依頼できる。" },
      prompt: "職場で上司に資料を確認してほしいとき、最も適切な表現はどれですか。", options: ["課長、この資料をご確認いただけますでしょうか。", "課長、この資料を拝見していただきたいです。", "課長、この資料をご覧になるつもりですか。", "課長、この資料を見てくださいませんか。"], answer: 0,
      explanation: { "zh-TW": "「ご確認いただけますでしょうか」為標準敬語；「拝見する」為謙讓語不可用於上司動作。", ja: "「ご確認いただけますでしょうか」が最適です。「拝見する」は謙譲語です。" } },
    { id: "B1-2", level: "B1", skill: { "zh-TW": "文法・反事實", ja: "文法・仮定" }, canDo: { "zh-TW": "Can-Do (B1)：能用假設句表達對過去的惋惜。", ja: "Can-Do (B1)：過去の出来事への後悔を表せる。" },
      prompt: "「もう少し早く出発していれば、終電に＿＿＿＿のに。」", options: ["間に合った", "間に合う", "間に合えば", "間に合っていたら"], answer: 0,
      explanation: { "zh-TW": "「〜ていれば、〜たのに」表達對過去未實現結果的懊悔。", ja: "反事実の仮定と後悔を表す「〜ていれば、〜たのに」構文です。" } },
    { id: "B1-3", level: "B1", skill: { "zh-TW": "読解・主旨", ja: "読解・要旨" }, canDo: { "zh-TW": "Can-Do (B1)：能掌握探討生活現象短文的核心問題點。", ja: "Can-Do (B1)：短い文章の問題点を把握できる。" },
      prompt: "「近年、リモートワークの普及により通勤時間が減った一方で、仕事と私生活の境界が曖昧になり、かえって疲労がたまるという声も少なくない。」\n問題点はどれですか。", options: ["仕事と私生活の区切りがつきにくく疲れがたまること", "通勤時間が長くなって体力を消耗すること", "オンライン会議のシステムが不安定なこと", "自宅で作業する人が減っていること"], answer: 0,
      explanation: { "zh-TW": "「一方で」後面明確指出公私界線模糊導致疲勞累積。", ja: "「一方で」以降に公私の境界が曖昧になり疲労がたまる点が述べられています。" } },
    { id: "B1-4", level: "B1", skill: { "zh-TW": "文法・受身", ja: "文法・受身" }, canDo: { "zh-TW": "Can-Do (B1)：能正確表達日常意外或困擾情境（迷惑被動）。", ja: "Can-Do (B1)：被害や迷惑を表す受身表現が使える。" },
      prompt: "「朝の満員電車で、隣の人に足を＿＿＿＿。」", options: ["踏まれた", "踏んだ", "踏ませた", "踏んでしまった"], answer: 0,
      explanation: { "zh-TW": "「足を踏まれる」為日語典型的所有物被動（迷惑受身）。", ja: "他人の行為による迷惑を表す受身形「踏まれた」が適切です。" } },
    { id: "B1-5", level: "B1", skill: { "zh-TW": "語彙・接續", ja: "語彙・接続" }, canDo: { "zh-TW": "Can-Do (B1)：能用合適的副詞表達「儘管如此仍然…」。", ja: "Can-Do (B1)：逆接の接続詞を適切に使い分けられる。" },
      prompt: "「試験に向けて毎日勉強した。＿＿＿＿、合格できなかった。」", options: ["それにもかかわらず", "したがって", "たとえば", "すなわち"], answer: 0,
      explanation: { "zh-TW": "「それにもかかわらず」表示強烈轉折「儘管如此」。", ja: "予想に反する結果を示す「それにもかかわらず」が自然です。" } },

    // ---- B2 (5 題) ----
    { id: "B2-1", level: "B2", skill: { "zh-TW": "文法・論理接續", ja: "文法・論理接続" }, canDo: { "zh-TW": "Can-Do (B2)：能運用書面語接續詞呈現兩面對比。", ja: "Can-Do (B2)：多面的な対比を論理的に示せる。" },
      prompt: "「新製品のデザインは高く評価された。＿＿＿＿、生産コストの高さが課題として残っている。」", options: ["一方で", "すなわち", "したがって", "とりわけ"], answer: 0,
      explanation: { "zh-TW": "並列優點與課題時使用「一方で」。", ja: "肯定的評価と課題を対比するため「一方で」が最適です。" } },
    { id: "B2-2", level: "B2", skill: { "zh-TW": "やり取り・配慮", ja: "やり取り・配慮" }, canDo: { "zh-TW": "Can-Do (B2)：能在商務場合運用緩衝語委婉拒絕。", ja: "Can-Do (B2)：配慮表現を用いて丁重に断れる。" },
      prompt: "取引先からの急な納期短縮の依頼を、関係性を損なわずに丁重に断る表現はどれですか。", options: ["せっかくのご要望ですが、日程的に対応いたしかねます。", "それは無理ですので、お断りします。", "忙しいので、今回は勘弁していただけますか。", "ご期待に沿えないのは御社の都合によるものです。"], answer: 0,
      explanation: { "zh-TW": "「せっかくのご要望ですが」＋「対応いたしかねます」兼具專業與禮貌。", ja: "クッション言葉＋「〜いたしかねます」がビジネス敬語として最適です。" } },
    { id: "B2-3", level: "B2", skill: { "zh-TW": "読解・論點推論", ja: "読解・論点推論" }, canDo: { "zh-TW": "Can-Do (B2)：能辨識語言教育評論中作者的核心主張。", ja: "Can-Do (B2)：論説文から筆者の主張を特定できる。" },
      prompt: "「誤用を恐れて発話を控えることは、一見正確さを保つ戦略のように思える。しかし、やり取りを通じた修正の機会を失う点では、むしろ習得を遅らせる要因となり得る。」\n筆者の主張はどれですか。", options: ["間違いを恐れて話さない姿勢は、かえって言語習得の妨げになる可能性がある。", "文法を完全に覚えてから話すべきだ。", "会話では速度だけを重視すればよい。", "他者からの修正は必要ない。"], answer: 0,
      explanation: { "zh-TW": "「しかし…むしろ…」明確指出過度怕錯不說會延緩習得。", ja: "「しかし」以降で、発話を控えることが習得を遅らせ得る点が主張されています。" } },
    { id: "B2-4", level: "B2", skill: { "zh-TW": "文法・書面語", ja: "文法・書き言葉" }, canDo: { "zh-TW": "Can-Do (B2)：能使用「〜に伴い」描述伴隨社會變遷的結果。", ja: "Can-Do (B2)：変化の連動を書き言葉で表せる。" },
      prompt: "「少子高齢化が進行する＿＿＿＿、地域医療の担い手不足が深刻化している。」", options: ["のに伴い", "おかげで", "くせに", "とはいえ"], answer: 0,
      explanation: { "zh-TW": "「〜に伴い」表示「隨著某變化而連帶發生」。", ja: "変化の連動を表す書き言葉「〜に伴い」が適切です。" } },
    { id: "B2-5", level: "B2", skill: { "zh-TW": "語彙・ニュアンス", ja: "語彙・類義語" }, canDo: { "zh-TW": "Can-Do (B2)：能區分客觀報導與主觀推測的書面表達。", ja: "Can-Do (B2)：客観的な評価表現を正しく使える。" },
      prompt: "「調査データの分析結果は、当初の仮説を＿＿＿＿裏付けるものであった。」", options: ["如実に", "うっかり", "せっかく", "あいにく"], answer: 0,
      explanation: { "zh-TW": "「如実に」意為「鮮明且真實地反映」，常搭配「物語る／裏付ける」。", ja: "「ありのままにはっきりと」を表す「如実に」が最も自然です。" } },

    // ---- C1 (5 題) ----
    { id: "C1-1", level: "C1", skill: { "zh-TW": "語彙・學術搭配", ja: "語彙・コロケーション" }, canDo: { "zh-TW": "Can-Do (C1)：能在學術結論精準選用抽象漢語搭配。", ja: "Can-Do (C1)：学術文脈で適切な語彙搭配を選べる。" },
      prompt: "「多角的な検証を経た結果、従来の仮説には根本的な見直しが＿＿＿＿という結論に至った。」", options: ["不可避である", "無頓着である", "迂闊である", "煩雑である"], answer: 0,
      explanation: { "zh-TW": "「見直しが不可避である」表示重新檢視已無法避免。", ja: "「見直しが不可避である」が文脈・コロケーションともに的確です。" } },
    { id: "C1-2", level: "C1", skill: { "zh-TW": "文法・強調構文", ja: "文法・強調構文" }, canDo: { "zh-TW": "Can-Do (C1)：能運用「〜てこそ」凸顯唯一關鍵條件。", ja: "Can-Do (C1)：強調構文で核心的要因を際立たせられる。" },
      prompt: "「長年にわたる現地調査の蓄積があって＿＿＿＿、この複雑な言語接触の実態が明らかになったのである。」", options: ["こそ", "ばかりに", "だけに", "ものを"], answer: 0,
      explanation: { "zh-TW": "「〜てこそ」強調「正因為有此累積才得以達成」。", ja: "強い肯定・強調を表す「〜てこそ」が適切です。" } },
    { id: "C1-3", level: "C1", skill: { "zh-TW": "読解・批判性閱讀", ja: "読解・批判的読解" }, canDo: { "zh-TW": "Can-Do (C1)：能掌握語言政策論述的批判觀點。", ja: "Can-Do (C1)：抽象的な学術段落の批判的論旨を抽出できる。" },
      prompt: "「言語政策をめぐる議論では『実用性』が経済的価値に還元されがちである。だが、言語学習が自己形成や他者理解の枠組みを再構築する契機となる以上、その意義を単なる市場価値の尺度のみで測ることは妥当性を欠く。」\n論旨に最も近いものはどれですか。", options: ["言語学習には自己形成や他者理解の側面があるため、市場価値だけで評価すべきではない。", "経済効果が高い言語のみを優先的に支援すべきだ。", "実用性を重視する学習者は異文化理解への関心が低い。", "アイデンティティ形成は母語習得のみによって達成される。"], answer: 0,
      explanation: { "zh-TW": "作者批評僅以經濟效益衡量語言教育的偏頗，強調其深層教育價值。", ja: "「単なる市場価値の尺度のみで測ることは妥当性を欠く」という結語に対応しています。" } },
    { id: "C1-4", level: "C1", skill: { "zh-TW": "文法・極端假設", ja: "文法・書面構文" }, canDo: { "zh-TW": "Can-Do (C1)：能理解「〜を余儀なくされる」之被動受制語感。", ja: "Can-Do (C1)：高度な書き言葉受動態を運用できる。" },
      prompt: "「予想外の予算削減により、研究計画の大幅な縮小を＿＿＿＿。」", options: ["余儀なくされた", "ものともしなかった", "極めつけた", "かぎらずにあった"], answer: 0,
      explanation: { "zh-TW": "「〜を余儀なくされる」表示「迫於無奈只得採取某措施」。", ja: "やむを得ずそうさせられる意味の「余儀なくされた」が最適です。" } },
    { id: "C1-5", level: "C1", skill: { "zh-TW": "語用・討論緩衝", ja: "語用・学術討論" }, canDo: { "zh-TW": "Can-Do (C1)：能在學術研討會上委婉且堅定地提出不同觀點。", ja: "Can-Do (C1)：ゼミや学会で丁重に異論を提示できる。" },
      prompt: "学会の質疑応答で、発表者の解釈に異論を述べる最も適切な切り出しはどれですか。", options: ["大変興味深いご発表でしたが、一点、別の解釈の可能性についても伺いたく存じます。", "その結論は明らかに間違っていると思います。", "ご説明が分かりにくかったので、もう一度最初から言ってください。", "私はその説には全く賛成できません。"], answer: 0,
      explanation: { "zh-TW": "先肯定發表價值，再以「一点、別の解釈の可能性について…」委婉提出質疑。", ja: "肯定的な導入から謙譲表現を添えて論点を提示する学術的配慮表現です。" } },

    // ---- C2 (5 題) ----
    { id: "C2-1", level: "C2", skill: { "zh-TW": "語用・學術克制", ja: "語用・学術文体" }, canDo: { "zh-TW": "Can-Do (C2)：能在論文結論客觀且克制地說明研究限制。", ja: "Can-Do (C2)：研究の限界を抑制的な学術文体で記述できる。" },
      prompt: "査読論文の結論部で、自らの分析の限界を学術的かつ抑制的に示す文として最も適切なものはどれですか。", options: ["本稿の知見は特定の調査対象群に基づくものであり、一般化にあたってはなお慎重な検討を要する。", "データが少なすぎたため信頼性は全く保証できないと言わざるを得ない。", "限界はあるものの、どんな学習環境にもそのまま適用して差し支えないだろう。", "先行研究の誤りが完全に覆されたことは火を見るより明らかである。"], answer: 0,
      explanation: { "zh-TW": "高階學術寫作的 Hedging 策略：既不妄自菲薄，也不過度推論。", ja: "過度な自己否定や過大一般化を避け、客観的・抑制的に述べる文体です。" } },
    { id: "C2-2", level: "C2", skill: { "zh-TW": "文法・高階讓步", ja: "文法・高度譲歩" }, canDo: { "zh-TW": "Can-Do (C2)：能精準掌握「いかに〜であろうとも」之呼應構文。", ja: "Can-Do (C2)：「いかに〜あろうとも」を的確に運用できる。" },
      prompt: "「制度設計の理念がいかに崇高で＿＿＿＿、現場の運用実態と乖離していれば実効性は形骸化を免れない。」", options: ["あろうとも", "あるまいと", "あっては", "あるからには"], answer: 0,
      explanation: { "zh-TW": "「いかに〜（で）あろうとも」為極端讓步的高階書面構文。", ja: "副詞「いかに」と呼応する強い譲歩構文です。" } },
    { id: "C2-3", level: "C2", skill: { "zh-TW": "読解・理論辨析", ja: "読解・理論精読" }, canDo: { "zh-TW": "Can-Do (C2)：能辨析「複言語主義」與舊有多語言並存模型之差異。", ja: "Can-Do (C2)：類似学術概念の本質的差異を把握できる。" },
      prompt: "「CEFRの『複言語主義』は、複数言語を母語話者並みに均等に習得する『多言語並存モデル』とは一線を画す。個人の言語レパートリーを部分的・非対称的な資源の総体として捉え直し、状況に応じて動員し意味を交渉する力に価値を見出す。」\n最も正確な解釈はどれですか。", options: ["不均衡・部分的な言語資源であっても、文脈に応じて柔軟に統合・活用する能力を重視する視点。", "複数言語で母語話者と同等の均衡した能力を獲得することを目指す理念。", "各言語を独立体系として切り離し、言語間の干渉を防ぐ手法。", "単一の国際共通語へ翻訳して他言語学習の負担を減らす立場。"], answer: 0,
      explanation: { "zh-TW": "準確對應文中「部分的・非対称的な資源の総体」與「動員し意味を交渉する力」。", ja: "「部分的・非対称的な資源を文脈に応じて動員する」という要旨を的確に言い換えています。" } },
    { id: "C2-4", level: "C2", skill: { "zh-TW": "語彙・精緻表現", ja: "語彙・精緻表現" }, canDo: { "zh-TW": "Can-Do (C2)：能精準理解「形骸化」「看過できない」等評論高階語彙。", ja: "Can-Do (C2)：評論・学術文章の高度な表現を識別できる。" },
      prompt: "「制度の趣旨が現場に浸透しないまま規定のみが増え続ければ、本来目指された理念は＿＿＿＿。」", options: ["骨抜きになりかねない", "折り紙つきである", "お墨付きを得る", "一網打尽にされる"], answer: 0,
      explanation: { "zh-TW": "「骨抜きになる」意為「抽離核心、流於形式」，與「理念未能落實」完美呼應。", ja: "実質を失い形だけになる意味の「骨抜きになりかねない」が文脈に合致します。" } },
    { id: "C2-5", level: "C2", skill: { "zh-TW": "文法・文語呼應", ja: "文法・文語的構文" }, canDo: { "zh-TW": "Can-Do (C2)：能掌握高階學術書面語中的「〜なくしては」條件句。", ja: "Can-Do (C2)：「〜なくしては〜ない」の呼応を正確に使える。" },
      prompt: "「当事者の声を丁寧に掬い上げる質的調査＿＿＿＿、教育政策の実態に即した評価は成り立たない。」", options: ["なくしては", "からには", "にあたって", "にせよ"], answer: 0,
      explanation: { "zh-TW": "「〜なくしては〜成り立たない」強調「若缺乏該必要條件，後果絕難成立」。", ja: "必須条件の欠如による不成立を表す「〜なくしては〜ない」構文です。" } }
  ];

  /* ------------------------------------------------------------------------
     5. 日語口說 Can-Do 任務題庫（A1–A2 / B1–B2 / C1–C2）
     ------------------------------------------------------------------------ */
  const SPEAKING_TASKS = [
    {
      id: "sp-a",
      levelLabel: "A1–A2",
      "zh-TW": {
        option: "A1–A2：自我介紹與週末計畫",
        canDo: "Can-Do (A1–A2)：能用簡單日語介紹自己、興趣與最近想做的事情。",
        prompt: "あなたの名前、住んでいる場所、趣味、そして次の休みにしたいことを、簡単な日本語で30秒〜1分ほど話してください。"
      },
      ja: {
        option: "A1–A2：自己紹介と休日の予定",
        canDo: "Can-Do (A1–A2)：自分のことや趣味・予定を簡単な日本語で話せる。",
        prompt: "あなたの名前、住んでいる場所、趣味、そして次の休みにしたいことを、簡単な日本語で30秒〜1分ほど話してください。"
      }
    },
    {
      id: "sp-b",
      levelLabel: "B1–B2",
      "zh-TW": {
        option: "B1–B2：學習日語的動機與經驗意見",
        canDo: "Can-Do (B1–B2)：能條理分明地說明自己的學習經驗、遇到的困難及解決方法。",
        prompt: "あなたが日本語を学び始めたきっかけと、学習の中で難しいと感じたこと、そしてそれをどう乗り越えようとしているか、理由や例を挙げて1〜2分で説明してください。"
      },
      ja: {
        option: "B1–B2：日本語学習の動機と課題",
        canDo: "Can-Do (B1–B2)：経験や意見を理由・例を挙げて論理的に説明できる。",
        prompt: "あなたが日本語を学び始めたきっかけと、学習の中で難しいと感じたこと、そしてそれをどう乗り越えようとしているか、理由や例を挙げて1〜2分で説明してください。"
      }
    },
    {
      id: "sp-c",
      levelLabel: "C1–C2",
      "zh-TW": {
        option: "C1–C2：AI 與外語／日語教育的批判討論",
        canDo: "Can-Do (C1–C2)：能針對抽象教育議題分析正反面利弊，並以學術克制語氣提出個人主張。",
        prompt: "生成AI（例：Gemini）の普及は、外国語・日本語教育の現場にどのような可能性と課題をもたらすと考えますか。複言語主義や評価の観点も含め、あなたの見解を論理的かつ丁寧に述べてください。"
      },
      ja: {
        option: "C1–C2：生成AIと日本語教育に関する論述",
        canDo: "Can-Do (C1–C2)：抽象的な教育課題について多角的に論じ、洗練された表現で主張できる。",
        prompt: "生成AI（例：Gemini）の普及は、外国語・日本語教育の現場にどのような可能性と課題をもたらすと考えますか。複言語主義や評価の観点も含め、あなたの見解を論理的かつ丁寧に述べてください。"
      }
    }
  ];

  /* ------------------------------------------------------------------------
     6. 工具函式
     ------------------------------------------------------------------------ */
  function shuffleArray(arr) {
    // Fisher-Yates 洗牌演算法
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function hashPassword(username, password) {
    const input = `cefr_jp_v2::${username.toLowerCase()}::${password}`;
    let h1 = 0xdeadbeef ^ input.length;
    let h2 = 0x41c6ce57 ^ input.length;
    for (let i = 0; i < input.length; i++) {
      const ch = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
  }

  function loadSettings() {
    try {
      return { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem(STORAGE_KEYS.SETTINGS) || "{}")) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }
  function saveSettings(s) { localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(s)); }

  function loadUsers() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.USERS) || "{}"); } catch { return {}; }
  }
  function saveUsers(u) { localStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify(u)); }

  const MERCURY_DEFAULT_BASE = "https://air.cgu.edu.tw/mercuryapi/v1";
  const MERCURY_MODELS = [
    { id: "gemma-4-26b-a4b-it", label: "gemma-4-26b-a4b-it（推薦・免費對話）" },
    { id: "gemma-4-e4b", label: "gemma-4-e4b（最快・免費短任務）" },
    { id: "mistral-small-4-119b-2603", label: "mistral-small-4-119b-2603（免費）" },
    { id: "nemotron-3.5-bolt-74b-a9b", label: "nemotron-3.5-bolt-74b-a9b（免費）" },
    { id: "gpt-oss-120b", label: "gpt-oss-120b（推理・免費）" },
    { id: "nemotron-3-super-120b-a12b", label: "nemotron-3-super-120b-a12b（推理・免費）" }
  ];

  function getGeminiConfig() {
    const provider = localStorage.getItem("jp_cefr_ai_provider_v2") || "mercury";
    const baseUrl = (localStorage.getItem("jp_cefr_ai_base_v2") || MERCURY_DEFAULT_BASE).trim().replace(/\/+$/, "");
    const defaultModel = provider === "mercury" ? "gemma-4-26b-a4b-it" : "auto";
    return {
      provider,
      baseUrl,
      apiKey: (localStorage.getItem(STORAGE_KEYS.GEMINI_KEY) || "").trim(),
      model: localStorage.getItem(STORAGE_KEYS.GEMINI_MODEL) || defaultModel
    };
  }

  function extractJsonFromText(rawText) {
    const text = String(rawText || "").trim();
    // 移除可能的 ```json ... ``` 標記
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1].trim() : text;
    try {
      return JSON.parse(candidate);
    } catch {
      const startObj = candidate.indexOf("{");
      const endObj = candidate.lastIndexOf("}");
      const startArr = candidate.indexOf("[");
      const endArr = candidate.lastIndexOf("]");
      if (startArr !== -1 && endArr > startArr && (startObj === -1 || startArr < startObj)) {
        return JSON.parse(candidate.slice(startArr, endArr + 1));
      }
      if (startObj !== -1 && endObj > startObj) {
        return JSON.parse(candidate.slice(startObj, endObj + 1));
      }
      throw new Error("模型未回傳有效的 JSON 格式");
    }
  }

  function syncProviderUI(provider, keepModel) {
    const baseGroup = document.getElementById("mercuryBaseUrlGroup");
    const sel = document.getElementById("geminiModelSelect");
    const keyInput = document.getElementById("geminiApiKeyInput");
    if (baseGroup) baseGroup.hidden = true;
    if (keyInput) keyInput.placeholder = provider === "mercury" ? "sk-mercury-..." : "AIza...";
    if (!sel) return;
    if (provider === "mercury") {
      sel.innerHTML = MERCURY_MODELS.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`).join("");
      sel.value = MERCURY_MODELS.some((m) => m.id === keepModel) ? keepModel : "gemma-4-26b-a4b-it";
    } else {
      sel.innerHTML = `<option value="auto">自動偵測此金鑰最新可用模型（推薦）</option>
        <option value="gemini-2.5-flash">gemini-2.5-flash</option>
        <option value="gemini-2.0-flash">gemini-2.0-flash</option>`;
      sel.value = (keepModel && !MERCURY_MODELS.some((m) => m.id === keepModel)) ? keepModel : "auto";
    }
  }

  function t(key) { return I18N[state.lang][key]; }

  function escapeHtml(str) {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function generateReportId() {
    const d = new Date();
    const y = d.getFullYear();
    const rand = Math.floor(1000 + Math.random() * 9000);
    return `CEFR-${y}-${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${rand}`;
  }

  /* ------------------------------------------------------------------------
     6B. Firebase Auth + Cloud Firestore 整合層（雙模式：有設定即雲端同步）
     ------------------------------------------------------------------------ */
  const fb = {
    enabled: false,
    auth: null,
    db: null,
    currentUid: null
  };

  function getActiveFirebaseConfig() {
    // 優先讀取教師設定面板貼上的 JSON，其次讀取 firebase-config.js
    const saved = localStorage.getItem("jp_cefr_firebase_cfg_v2");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.apiKey && parsed.projectId) return parsed;
      } catch { /* ignore invalid json */ }
    }
    if (window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.apiKey && window.FIREBASE_CONFIG.projectId) {
      return window.FIREBASE_CONFIG;
    }
    return null;
  }

  function updateFirebaseBadge(status, text) {
    const el = document.getElementById("firebaseStatusBadge");
    if (!el) return;
    el.className = `gemini-status ${status}`;
    el.textContent = text;
  }

  function initFirebase() {
    const cfg = getActiveFirebaseConfig();
    const gBtn = document.getElementById("firebaseGoogleLoginBtn");
    if (!cfg || !window.firebase) {
      fb.enabled = false;
      if (gBtn) gBtn.hidden = true;
      updateFirebaseBadge("offline", "Firebase：尚未設定（目前使用本機 localStorage 模式）");
      return;
    }
    try {
      const app = window.firebase.apps && window.firebase.apps.length
        ? window.firebase.app()
        : window.firebase.initializeApp(cfg);
      fb.auth = app.auth();
      fb.db = app.firestore();
      fb.enabled = true;
      if (gBtn) gBtn.hidden = false;
      updateFirebaseBadge("online", `✔ Firebase 已連線（專案：${cfg.projectId}），登入與測驗成績將同步雲端資料庫。`);

      fb.auth.onAuthStateChanged(async (user) => {
        if (!user) {
          fb.currentUid = null;
          // 保留訪客測試與管理員本機會話，不被 Firebase 未登入狀態清掉
          if (state.currentUser !== GUEST_KEY && state.currentUser !== ADMIN_KEY) {
            state.currentUser = null;
            localStorage.removeItem(STORAGE_KEYS.SESSION);
          }
          renderAuthOrDashboard();
          return;
        }
        const email = String(user.email || "").trim().toLowerCase();
        // 嚴格比對 Firestore 規則：僅限 @me.mcu.edu.tw 或 @mail.mcu.edu.tw 登入
        if (!isAllowedMCUEmail(email)) {
          fb.currentUid = null;
          state.currentUser = null;
          localStorage.removeItem(STORAGE_KEYS.SESSION);
          await fb.auth.signOut();
          const errEl = document.getElementById("loginError");
          if (errEl) {
            errEl.textContent = `帳號不符：本系統僅限銘傳大學 @me.mcu.edu.tw 或 @mail.mcu.edu.tw 帳號登入（您目前嘗試使用：${email || "未知"}）。`;
            errEl.hidden = false;
          } else {
            alert(`本系統僅限銘傳大學 @me.mcu.edu.tw 或 @mail.mcu.edu.tw 帳號登入！`);
          }
          renderAuthOrDashboard();
          return;
        }
        fb.currentUid = user.uid;
        const key = email;
        const users = loadUsers();
        if (!users[key]) {
          users[key] = {
            uid: user.uid,
            username: email,
            displayName: user.displayName || email.split("@")[0],
            authType: user.providerData?.[0]?.providerId === "google.com" ? "Firebase Google" : "Firebase Email",
            background: "3to5",
            createdAt: new Date().toISOString(),
            history: []
          };
          saveUsers(users);
        }
        state.currentUser = key;
        localStorage.setItem(STORAGE_KEYS.SESSION, key);
        if (ADMIN_EMAILS.includes(key)) {
          sessionStorage.setItem("jp_cefr_admin_autounlock", "1");
          localStorage.setItem("jp_cefr_admin_session", "1");
        }
        // 背景自動雙向同步：自動上傳本地未同步紀錄，並拉取雲端紀錄合併（學生無須手動按按鈕）
        try {
          const curLocal = (loadUsers()[key]?.history) || [];
          for (const h of curLocal) {
            if (h.reportId && !h.syncedToCloud) {
              await syncAssessmentToFirestore(loadUsers()[key], h);
            }
          }
          const snap = await fb.db.collection("assessments").where("uid", "==", user.uid).get();
          const byId = new Map();
          ((loadUsers()[key]?.history) || []).forEach((h) => { if (h.reportId) byId.set(h.reportId, h); });
          snap.forEach((doc) => {
            const d = doc.data();
            if (d.reportId) byId.set(d.reportId, { ...d, syncedToCloud: true });
          });
          const merged = Array.from(byId.values()).sort((a, b) =>
            String(b.createdAt || b.dateStr || "").localeCompare(String(a.createdAt || a.dateStr || ""))
          );
          const latestUsers = loadUsers();
          if (latestUsers[key]) {
            latestUsers[key].history = merged;
            saveUsers(latestUsers);
          }

          // 同步創作與寫作演習紀錄 (writing_submissions)
          const localCreative = (loadUsers()[key]?.creativeHistory) || [];
          for (const item of localCreative) {
            if (item.submissionId && !item.syncedToCloud) {
              await syncCreativeToFirestore(loadUsers()[key], item);
            }
          }
          const wSnap = await fb.db.collection("writing_submissions").where("uid", "==", user.uid).get();
          const wMap = new Map();
          ((loadUsers()[key]?.creativeHistory) || []).forEach((c) => { if (c.submissionId) wMap.set(c.submissionId, c); });
          wSnap.forEach((doc) => {
            const d = doc.data();
            if (d.submissionId) wMap.set(d.submissionId, { ...d, syncedToCloud: true });
          });
          const mergedCreative = Array.from(wMap.values()).sort((a, b) =>
            String(b.createdAt || b.dateStr || "").localeCompare(String(a.createdAt || a.dateStr || ""))
          );
          const latestUsers2 = loadUsers();
          if (latestUsers2[key]) {
            latestUsers2[key].creativeHistory = mergedCreative;
            saveUsers(latestUsers2);
          }
        } catch (err) {
          console.warn("Auto background sync skipped:", err);
        }
        renderAuthOrDashboard();
      });
    } catch (err) {
      fb.enabled = false;
      if (gBtn) gBtn.hidden = true;
      updateFirebaseBadge("error", `✘ Firebase 初始化失敗：${err.message}`);
    }
  }

  async function firebaseSignInWithGoogle() {
    if (!fb.enabled || !fb.auth) {
      alert("尚未設定 Firebase，請先在 firebase-config.js 或「教師管理 → 系統設定」填入設定。");
      return;
    }
    showLoading("Google 帳號登入中", "正在開啟 Google 授權視窗…", 40);
    try {
      const provider = new window.firebase.auth.GoogleAuthProvider();
      const cred = await fb.auth.signInWithPopup(provider);
      const user = cred.user;
      if (!isAllowedMCUEmail(user.email || "")) {
        await fb.auth.signOut();
        alert(`本系統僅限銘傳大學 @me.mcu.edu.tw 或 @mail.mcu.edu.tw 帳號登入！\n（您選擇的帳號：${user.email || "未知"}）`);
        return;
      }
      await syncUserProfileToFirestore(user.uid, {
        uid: user.uid,
        username: user.email,
        displayName: user.displayName || user.email.split("@")[0],
        authType: "Firebase Google",
        background: "3to5"
      });
      resetQuizPanelsToIntro();
      renderAuthOrDashboard();
    } catch (err) {
      alert(`Google 登入失敗：${err.message}`);
    } finally {
      hideLoading();
    }
  }

  async function syncUserProfileToFirestore(uid, profile) {
    if (!fb.enabled || !fb.db || !uid) return;
    try {
      await fb.db.collection("users").doc(uid).set({
        ...profile,
        updatedAt: new Date().toISOString()
      }, { merge: true });
    } catch (err) {
      console.warn("Firestore user profile sync error:", err);
    }
  }

  async function syncAssessmentToFirestore(userRecord, recObj) {
    if (isGuestUser()) return false;
    if (!fb.enabled || !fb.db || !fb.currentUid) return false;
    try {
      const payload = {
        ...recObj,
        syncedToCloud: true,
        uid: fb.currentUid,
        email: userRecord.username,
        displayName: userRecord.displayName,
        authType: userRecord.authType || "Firebase",
        background: userRecord.background || "",
        createdAt: recObj.createdAt || new Date().toISOString()
      };
      await fb.db.collection("assessments").doc(recObj.reportId).set(payload, { merge: true });
      // 回寫本地同步狀態為已上傳
      const users = loadUsers();
      const key = String(userRecord.username || "").toLowerCase();
      if (users[key] && Array.isArray(users[key].history)) {
        const idx = users[key].history.findIndex((h) => h.reportId === recObj.reportId);
        if (idx !== -1) {
          users[key].history[idx].syncedToCloud = true;
          saveUsers(users);
          renderHistoryTable(users[key].history);
        }
      }
      return true;
    } catch (err) {
      console.warn("Firestore assessment save error:", err);
      return false;
    }
  }

  async function syncCreativeToFirestore(userRecord, itemObj) {
    if (isGuestUser()) return false;
    if (!fb.enabled || !fb.db || !fb.currentUid) return false;
    try {
      const payload = {
        ...itemObj,
        syncedToCloud: true,
        uid: fb.currentUid,
        email: userRecord.username,
        displayName: userRecord.displayName,
        authType: userRecord.authType || "Firebase",
        createdAt: itemObj.createdAt || new Date().toISOString()
      };
      await fb.db.collection("writing_submissions").doc(itemObj.submissionId).set(payload, { merge: true });
      const users = loadUsers();
      const key = String(userRecord.username || "").toLowerCase();
      if (users[key] && Array.isArray(users[key].creativeHistory)) {
        const idx = users[key].creativeHistory.findIndex((c) => c.submissionId === itemObj.submissionId);
        if (idx !== -1) {
          users[key].creativeHistory[idx].syncedToCloud = true;
          saveUsers(users);
          renderCreativeHistoryTable(users[key].creativeHistory);
        }
      }
      return true;
    } catch (err) {
      console.warn("Firestore writing submission save error:", err);
      return false;
    }
  }

  async function syncCurrentUserHistoryBidirectional() {
    if (!fb.enabled || !fb.db || !fb.currentUid || !state.currentUser) {
      alert("請先登入 Firebase 帳號後再進行雲端同步。");
      return;
    }
    showLoading("同步測驗紀錄中", "正在將本地紀錄上傳並與 Firebase Firestore 雙向合併…", 45);
    try {
      const users = loadUsers();
      const userRec = users[state.currentUser];
      if (!userRec) return;

      // 1. 先上傳尚未同步至雲端的本地紀錄
      const localList = Array.isArray(userRec.history) ? userRec.history : [];
      let uploaded = 0;
      for (const h of localList) {
        if (!h.reportId) continue;
        if (!h.syncedToCloud) {
          const ok = await syncAssessmentToFirestore(userRec, h);
          if (ok) uploaded += 1;
        }
      }

      // 2. 從 Firestore 拉取該學生的所有紀錄並與本地合併
      updateLoading("正在讀取 Firebase 雲端歷史紀錄…", 80);
      const snap = await fb.db.collection("assessments").where("uid", "==", fb.currentUid).get();
      const latestUsers = loadUsers();
      const current = latestUsers[state.currentUser];
      const byId = new Map();
      (current.history || []).forEach((h) => { if (h.reportId) byId.set(h.reportId, h); });
      snap.forEach((doc) => {
        const d = doc.data();
        if (d.reportId) byId.set(d.reportId, { ...d, syncedToCloud: true });
      });
      const merged = Array.from(byId.values()).sort((a, b) =>
        String(b.createdAt || b.dateStr || "").localeCompare(String(a.createdAt || a.dateStr || ""))
      );
      current.history = merged;
      saveUsers(latestUsers);
      renderAuthOrDashboard();
      updateLoading(`同步完成！（新上傳 ${uploaded} 筆，共 ${merged.length} 筆）`, 100);
      await sleep(450);
    } catch (err) {
      alert(`雲端同步失敗：${err.message}`);
    } finally {
      hideLoading();
    }
  }

  async function syncAllCloudRecordsToTeacher() {
    if (!fb.enabled || !fb.db || !fb.currentUid) return;
    try {
      const snap = await fb.db.collection("assessments").get();
      if (snap.empty) return;
      const users = loadUsers();
      snap.forEach((doc) => {
        const d = doc.data();
        const key = String(d.email || d.uid || "").toLowerCase();
        if (!key) return;
        if (!users[key]) {
          users[key] = {
            uid: d.uid,
            username: d.email || d.uid,
            displayName: d.displayName || "學生",
            authType: d.authType || "Firebase",
            background: d.background || "",
            createdAt: d.createdAt || new Date().toISOString(),
            history: []
          };
        }
        users[key].history = users[key].history || [];
        if (!users[key].history.some((x) => x.reportId && x.reportId === d.reportId)) {
          users[key].history.push(d);
        }
      });
      Object.values(users).forEach((u) => {
        if (u.history) u.history.sort((a, b) => String(b.dateStr || "").localeCompare(String(a.dateStr || "")));
      });
      saveUsers(users);
    } catch (err) {
      console.warn("Teacher cloud sync error:", err);
    }
  }

  /* ------------------------------------------------------------------------
     7. Google Identity Services (GIS) 與 Gemini API 呼叫
     ------------------------------------------------------------------------ */
  function decodeJwtPayload(token) {
    const base64Url = token.split(".")[1];
    const base64 = base64Url.replaceAll("-", "+").replaceAll("_", "/");
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split("")
        .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    return JSON.parse(jsonPayload);
  }

  function isEmailAllowedByDomain(email) {
    const settings = loadSettings();
    const raw = (settings.allowedDomains || "").trim();
    if (!raw) return true;
    const allowed = raw.split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
    const lowerEmail = email.toLowerCase();
    return allowed.some((dom) => lowerEmail.endsWith(dom) || lowerEmail.endsWith("@" + dom));
  }

  function initGoogleSignInButton() {
    const container = document.getElementById("googleSignInBtnContainer");
    const settings = loadSettings();
    if (!container) return;
    container.innerHTML = "";

    if (!settings.googleClientId) {
      container.innerHTML = `<span class="muted" style="font-size:0.82rem;">（尚未於「教師管理 → 系統設定」填入 Google Client ID，目前使用下方學校信箱表單或本地帳號登入）</span>`;
      return;
    }

    if (window.google && window.google.accounts && window.google.accounts.id) {
      window.google.accounts.id.initialize({
        client_id: settings.googleClientId,
        callback: (response) => {
          try {
            const payload = decodeJwtPayload(response.credential);
            const email = payload.email || "";
            if (!isEmailAllowedByDomain(email)) {
              alert(I18N[state.lang].errDomain(settings.allowedDomains));
              return;
            }
            const users = loadUsers();
            const key = email.toLowerCase();
            if (!users[key]) {
              users[key] = {
                username: email,
                displayName: payload.name || email.split("@")[0],
                authType: "Google OAuth",
                background: "3to5",
                createdAt: new Date().toISOString(),
                history: []
              };
              saveUsers(users);
            }
            state.currentUser = key;
            localStorage.setItem(STORAGE_KEYS.SESSION, key);
            resetQuizPanelsToIntro();
            renderAuthOrDashboard();
          } catch (err) {
            console.error("GIS parse error:", err);
          }
        }
      });
      window.google.accounts.id.renderButton(container, { theme: "outline", size: "large", width: 280 });
    } else {
      container.innerHTML = `<span class="muted" style="font-size:0.82rem;">（離線或瀏覽器封鎖外部指令碼，無法載入 Google 按鈕）</span>`;
    }
  }

  async function fetchAvailableGeminiModels(apiKey) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url);
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 140)}`);
    }
    const data = await res.json();
    const models = (data.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
      .map((m) => (m.name || "").replace(/^models\//, ""))
      .filter((name) => name.includes("gemini") && !name.includes("embedding") && !name.includes("tts") && !name.includes("image"));
    // 優先排序：flash 最新版排最前面
    models.sort((a, b) => {
      const score = (n) => (n.includes("flash") ? 10 : 0) + (n.includes("lite") ? -1 : 0) + (n.includes("preview") ? -2 : 0);
      return score(b) - score(a) || b.localeCompare(a);
    });
    return models;
  }

  function populateGeminiModelSelect(models, selectedModel) {
    const sel = document.getElementById("geminiModelSelect");
    if (!sel || !models.length) return;
    sel.innerHTML = `<option value="auto">自動偵測此金鑰最新可用模型（推薦）</option>` +
      models.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join("");
    if (selectedModel && models.includes(selectedModel)) {
      sel.value = selectedModel;
    } else {
      sel.value = models[0];
    }
  }

  async function resolveWorkingGeminiModel(apiKey, preferredModel) {
    if (preferredModel && preferredModel !== "auto") return preferredModel;
    const models = await fetchAvailableGeminiModels(apiKey);
    if (!models.length) throw new Error("此 API Key 找不到可用的 Gemini generateContent 模型");
    populateGeminiModelSelect(models, models[0]);
    localStorage.setItem(STORAGE_KEYS.GEMINI_MODEL, models[0]);
    return models[0];
  }

  async function callOpenAICompatibleJSON(promptText, cfg) {
    const url = `${cfg.baseUrl}/chat/completions`;
    const isReasoning = cfg.model.includes("oss") || cfg.model.includes("nemotron-3-super");
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: "system", content: "You must reply strictly with valid JSON only. No extra prose or markdown." },
          { role: "user", content: promptText }
        ],
        temperature: 0.3,
        max_tokens: isReasoning ? 3072 : 2048
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 140)}`);
    }
    const data = await res.json();
    const rawText = data?.choices?.[0]?.message?.content || "";
    return extractJsonFromText(rawText);
  }

  async function callGeminiJSON(promptText, _retried = false) {
    const cfg = getGeminiConfig();
    if (!cfg.apiKey) throw new Error("NO_API_KEY");
    if (cfg.provider === "mercury") {
      return callOpenAICompatibleJSON(promptText, cfg);
    }
    const model = await resolveWorkingGeminiModel(cfg.apiKey, cfg.model);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.4 }
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      // 若指定模型 404（例如舊版模型下架），自動重新偵測並重試一次
      if (res.status === 404 && !_retried) {
        localStorage.setItem(STORAGE_KEYS.GEMINI_MODEL, "auto");
        return callGeminiJSON(promptText, true);
      }
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 140)}`);
    }
    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return extractJsonFromText(rawText);
  }

  function updateGeminiStatusUI(status, message) {
    state.geminiStatus = status;
    const badge = document.getElementById("geminiStatusBadge");
    const dashPill = document.getElementById("dashGeminiPill");
    if (badge) {
      badge.className = `gemini-status ${status}`;
      badge.textContent = message;
    }
    if (dashPill) {
      const cfg = getGeminiConfig();
      const tag = cfg.provider === "mercury" ? "Mercury" : "Gemini";
      dashPill.textContent = status === "online" ? `${tag}: ${cfg.model}` : "AI: 離線 / 本地評估";
    }
  }

  function showLoading(title, message, pct = 15) {
    const ov = document.getElementById("loadingOverlay");
    if (!ov) return;
    document.getElementById("loadingTitle").textContent = title;
    document.getElementById("loadingMessage").textContent = message;
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    document.getElementById("loadingProgressBar").style.width = `${clamped}%`;
    document.getElementById("loadingPercent").textContent = `${clamped}%`;
    ov.hidden = false;
  }

  function updateLoading(message, pct) {
    const ov = document.getElementById("loadingOverlay");
    if (!ov || ov.hidden) return;
    if (message !== undefined) document.getElementById("loadingMessage").textContent = message;
    if (pct !== undefined) {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      document.getElementById("loadingProgressBar").style.width = `${clamped}%`;
      document.getElementById("loadingPercent").textContent = `${clamped}%`;
    }
  }

  function hideLoading() {
    const ov = document.getElementById("loadingOverlay");
    if (ov) ov.hidden = true;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function testGeminiConnection() {
    const cfg = getGeminiConfig();
    if (!cfg.apiKey) {
      updateGeminiStatusUI("offline", t("geminiStatusOffline"));
      return;
    }
    if (cfg.provider === "mercury") {
      updateGeminiStatusUI("offline", `正在測試 Mercury API (${cfg.model})…`);
      showLoading(
        state.lang === "ja" ? "AI 接続テスト中" : "正在測試 AI 連線",
        `正在呼叫 Mercury API (${cfg.model})…`,
        35
      );
      try {
        await callOpenAICompatibleJSON('Return strictly JSON: {"ok": true}', cfg);
        updateLoading("連線成功！", 100);
        await sleep(300);
        updateGeminiStatusUI("online", `✔ 已成功連線至 Mercury API (${cfg.model})！可啟用免費 AI 口說評分與動態出題。`);
      } catch (err) {
        const hint = String(err.message).includes("Failed to fetch")
          ? "（可能被瀏覽器 CORS 跨域限制或網路阻擋）"
          : "";
        updateGeminiStatusUI("error", `✘ 連線失敗：${err.message} ${hint}`);
      } finally {
        hideLoading();
      }
      return;
    }
    updateGeminiStatusUI("offline", "正在偵測此金鑰可用且有額度的 Gemini 模型…");
    showLoading(
      state.lang === "ja" ? "Gemini 接続テスト中" : "正在測試 Gemini 連線",
      "正在偵測此金鑰可用且有額度的模型…",
      25
    );
    try {
      const models = await fetchAvailableGeminiModels(cfg.apiKey);
      if (!models.length) {
        throw new Error("找不到支援 generateContent 的 Gemini 模型");
      }
      // 把使用者指定的模型排第一，接著優先試 flash-lite / flash
      const ordered = [];
      if (cfg.model !== "auto" && models.includes(cfg.model)) ordered.push(cfg.model);
      const flashLiteFirst = [...models].sort((a, b) => {
        const s = (n) => (n.includes("flash-lite") ? 20 : n.includes("flash") ? 10 : 0) + (n.includes("preview") ? -2 : 0);
        return s(b) - s(a) || b.localeCompare(a);
      });
      for (const m of flashLiteFirst) {
        if (!ordered.includes(m)) ordered.push(m);
      }

      const candidates = ordered.slice(0, 6);
      let workingModel = null;
      let lastErr = null;
      for (const m of candidates) {
        updateGeminiStatusUI("offline", `正在嘗試連線模型：${m} …`);
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: 'Return strictly JSON: {"ok": true}' }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0 }
          })
        });
        if (res.ok) {
          workingModel = m;
          break;
        }
        const errText = await res.text();
        lastErr = `HTTP ${res.status} (${m}): ${errText.slice(0, 100)}`;
        // 遇到 404 或 429 就自動換下一個有額度的模型試
        if (res.status !== 404 && res.status !== 429) break;
      }

      populateGeminiModelSelect(models, workingModel || ordered[0]);
      if (workingModel) {
        localStorage.setItem(STORAGE_KEYS.GEMINI_MODEL, workingModel);
        updateGeminiStatusUI("online", `✔ 已自動連線至有額度的模型：${workingModel}（共偵測 ${models.length} 個模型），可啟用 AI 口說評分與動態出題！`);
      } else {
        throw new Error(`${lastErr || "所有候選模型皆回傳額度不足 (429)"} — 請檢查 Google AI Studio 免費額度或帳單設定；不連 Gemini 仍可使用本地 Can-Do 評分完整測驗。`);
      }
    } catch (err) {
      updateGeminiStatusUI("error", `✘ 連線失敗：${err.message}`);
    } finally {
      hideLoading();
    }
  }

  /* ------------------------------------------------------------------------
     8. 亂序抽題 + 選項洗牌 + 可選 Gemini 動態生成題目
     ------------------------------------------------------------------------ */
  function buildShuffledCuratedQuiz() {
    const selected = [];
    for (const lvl of LEVEL_ORDER) {
      const pool = shuffleArray(QUESTION_BANK.filter((q) => q.level === lvl));
      const picked = pool.slice(0, 3);
      picked.forEach((q) => {
        // 同步洗牌選項順序並重新計算正確答案索引
        const optionPairs = q.options.map((text, idx) => ({ text, isCorrect: idx === q.answer }));
        const shuffledPairs = shuffleArray(optionPairs);
        selected.push({
          ...q,
          source: "curated",
          options: shuffledPairs.map((p) => p.text),
          answer: shuffledPairs.findIndex((p) => p.isCorrect)
        });
      });
    }
    // 題目整體亂序（打散 A1→C2 順序，更貼近正式電腦適性/隨機測驗，減少猜題規律）
    return shuffleArray(selected);
  }

  const BACKEND_API_URL = (
    window.BACKEND_API_URL ||
    localStorage.getItem("jp_cefr_backend_url_v3") ||
    ((window.location.port === "8000" && /^http:\/\/(localhost|127\.0\.0\.1):8000$/.test(window.location.origin))
      ? window.location.origin
      : "http://localhost:8000")
  ).replace(/\/+$/, "");
  const REQUIRED_AI_DOMAINS = ["me.mcu.edu.tw", "mail.mcu.edu.tw"];
  const REQUIRED_AI_DOMAIN = "me.mcu.edu.tw";

  function isAllowedMCUEmail(email) {
    const e = String(email || "").trim().toLowerCase();
    return REQUIRED_AI_DOMAINS.some((dom) => e.endsWith(`@${dom}`));
  }

  function isCurrentUserAllowedForAI() {
    if (isGuestUser()) return true;
    const email = (fb.auth?.currentUser?.email || state.currentUser || "").toLowerCase();
    return isAllowedMCUEmail(email);
  }

  async function callBackendAPI(path, payload) {
    const headers = { "Content-Type": "application/json" };
    if (isGuestUser()) {
      headers["Authorization"] = `Guest ${GUEST_KEY}:${GUEST_PASS}`;
    } else if (fb.auth && fb.auth.currentUser) {
      const idToken = await fb.auth.currentUser.getIdToken();
      headers["Authorization"] = `Bearer ${idToken}`;
    }
    const res = await fetch(`${BACKEND_API_URL}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload || {})
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        detail = errJson.detail || detail;
      } catch { /* ignore */ }
      throw new Error(detail);
    }
    return res.json();
  }

  async function checkBackendHealth() {
    const badge = document.getElementById("geminiStatusBadge");
    const pill = document.getElementById("dashGeminiPill");
    try {
      const res = await fetch(`${BACKEND_API_URL}/api/health`);
      if (!res.ok) throw new Error("not ok");
      const info = await res.json();
      const domain = info.allowedEmailDomain || REQUIRED_AI_DOMAIN;
      const msg = info.configured
        ? `✔ 後端 AI 已就緒（${info.model}｜僅限 @${domain}）`
        : `後端已連線，但尚未在 .env 設定 API Key（僅限 @${domain}）`;
      if (badge) { badge.className = `gemini-status ${info.configured ? "online" : "offline"}`; badge.textContent = msg; }
      if (pill) pill.textContent = info.configured ? `AI: ${info.model} (@${domain})` : "AI: 未設定金鑰";
    } catch {
      if (badge) { badge.className = "gemini-status offline"; badge.textContent = `後端 AI 服務尚未啟動（僅限 @${REQUIRED_AI_DOMAIN}；離線時使用本地評估器）`; }
      if (pill) pill.textContent = "AI: 本地 Can-Do 評估";
    }
  }

  async function tryGenerateGeminiQuestions() {
    if (!isCurrentUserAllowedForAI()) {
      throw new Error(`僅限 @${REQUIRED_AI_DOMAIN} 學校信箱可呼叫 Gemma 4 AI 生成題目`);
    }
    const data = await callBackendAPI("/api/ai/generate-questions", { countPerLevel: 2 });
    const arr = data.questions;
    if (!Array.isArray(arr) || arr.length < 6) throw new Error("Invalid AI question format");
    return arr.map((q, i) => {
      const pairs = shuffleArray(q.options.map((text, idx) => ({ text, isCorrect: idx === Number(q.answer) })));
      return {
        id: `AI-${Date.now()}-${i}`,
        level: LEVEL_ORDER.includes(q.level) ? q.level : LEVEL_ORDER[i % 6],
        source: "ai",
        skill: { "zh-TW": q.skillZh || "AI 綜合", ja: q.skillJa || "AI 総合" },
        canDo: { "zh-TW": q.canDoZh || "Can-Do 動態題", ja: q.canDoJa || "Can-Do 動的課題" },
        prompt: q.prompt,
        options: pairs.map((p) => p.text),
        answer: Math.max(0, pairs.findIndex((p) => p.isCorrect)),
        explanation: { "zh-TW": q.expZh || "由 Gemini 動態生成。", ja: q.expJa || "Geminiにより動的生成。" }
      };
    });
  }

  /* ------------------------------------------------------------------------
     9. 日語口說 Can-Do 錄音、語音轉寫與評分
     ------------------------------------------------------------------------ */
  function populateSpeakingTaskSelect() {
    const sel = document.getElementById("speakingTaskSelect");
    sel.innerHTML = SPEAKING_TASKS.map((task) => `<option value="${task.id}">${escapeHtml(task[state.lang].option)}</option>`).join("");
    // 預設挑選 B1–B2
    sel.value = "sp-b";
    renderSelectedSpeakingTask();
  }

  function renderSelectedSpeakingTask() {
    const sel = document.getElementById("speakingTaskSelect");
    const task = SPEAKING_TASKS.find((x) => x.id === sel.value) || SPEAKING_TASKS[1];
    document.getElementById("speakingPromptLevelBadge").textContent = task.levelLabel;
    document.getElementById("speakingTaskCanDo").textContent = task[state.lang].canDo;
    document.getElementById("speakingTaskPrompt").textContent = task[state.lang].prompt;
  }

  function formatSeconds(sec) {
    const m = String(Math.floor(sec / 60)).padStart(2, "0");
    const s = String(sec % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  async function startSpeakingRecording() {
    const supportNote = document.getElementById("speechSupportNote");
    const transcriptEl = document.getElementById("speakingTranscript");
    const startBtn = document.getElementById("startRecordBtn");
    const stopBtn = document.getElementById("stopRecordBtn");
    const timerEl = document.getElementById("recordingTimer");

    state.speaking.chunks = [];
    state.speaking.seconds = 0;
    timerEl.textContent = "00:00";
    timerEl.classList.add("recording");
    startBtn.disabled = true;
    stopBtn.disabled = false;
    state.speaking.isRecording = true;

    state.speaking.timerId = setInterval(() => {
      state.speaking.seconds += 1;
      timerEl.textContent = formatSeconds(state.speaking.seconds);
    }, 1000);

    // 1. 麥克風錄音（可重播）
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      state.speaking.recorder = recorder;
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) state.speaking.chunks.push(e.data);
      };
      recorder.onstop = () => {
        const mime = recorder.mimeType || "audio/mp4";
        const blob = new Blob(state.speaking.chunks, { type: mime });
        if (state.speaking.audioUrl) URL.revokeObjectURL(state.speaking.audioUrl);
        state.speaking.audioUrl = URL.createObjectURL(blob);
        const audioEl = document.getElementById("speakingAudioPreview");
        audioEl.src = state.speaking.audioUrl;
        audioEl.hidden = false;
        stream.getTracks().forEach((tr) => tr.stop());
      };
      recorder.start();
    } catch {
      supportNote.textContent = "（無法開啟麥克風：請於瀏覽器允許麥克風權限後重新錄音；本測驗僅支援語音轉文字）";
    }

    // 2. Web Speech API 即時日語轉寫
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRec) {
      const rec = new SpeechRec();
      rec.lang = "ja-JP";
      rec.continuous = true;
      rec.interimResults = true;
      let finalBuf = transcriptEl.value ? transcriptEl.value + " " : "";
      rec.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = event.results[i][0].transcript;
          if (event.results[i].isFinal) finalBuf += piece;
          else interim += piece;
        }
        transcriptEl.value = finalBuf + interim;
      };
      rec.onerror = () => {
        supportNote.textContent = "（語音辨識暫停，請重新點擊「開始錄音」或點「清除重錄」再說一次）";
      };
      try {
        rec.start();
        state.speaking.recognition = rec;
        supportNote.textContent = "正在即時辨識日語 (ja-JP)… 請直接開口作答";
      } catch {
        // ignore double-start
      }
    } else {
      supportNote.textContent = "（此瀏覽器不支援 Web Speech API 即時語音轉文字，請改用 Chrome / Edge / Safari 最新版進行口說實測）";
    }
  }

  function stopSpeakingRecording() {
    state.speaking.isRecording = false;
    clearInterval(state.speaking.timerId);
    document.getElementById("recordingTimer").classList.remove("recording");
    document.getElementById("startRecordBtn").disabled = false;
    document.getElementById("stopRecordBtn").disabled = true;

    if (state.speaking.recorder && state.speaking.recorder.state !== "inactive") {
      state.speaking.recorder.stop();
    }
    if (state.speaking.recognition) {
      try { state.speaking.recognition.stop(); } catch { /* ignore */ }
      state.speaking.recognition = null;
    }
    document.getElementById("speechSupportNote").textContent = "已停止錄音，請確認下方轉寫內容後點選評分。";
  }

  function evaluateSpeakingLocalCanDo(transcript) {
    // 本地規則型 Can-Do 啟發式評估（當無 API Key 或離線時使用）
    const text = transcript.trim();
    const len = text.length;
    const sentences = (text.match(/[。！？!?]/g) || []).length || (len > 15 ? 1 : 0);
    const connectors = (text.match(/(しかし|けれども|だが|なぜなら|そのため|したがって|さらに|一方で|まず|次に|最後に|から|ので)/g) || []).length;
    const politeMarks = (text.match(/(です|ます|ございます|いたします|存じます|でしょうか|と思います|と考えます)/g) || []).length;
    const kanjiCount = (text.match(/[\u4E00-\u9FFF]/g) || []).length;
    const kanjiRatio = len > 0 ? kanjiCount / len : 0;

    const task = Math.min(5, Math.max(1, Math.round(len / 32) + (sentences >= 2 ? 1 : 0)));
    const fluency = Math.min(5, Math.max(1, 1 + Math.min(2, sentences) + Math.min(2, connectors)));
    const range = Math.min(5, Math.max(1, 1 + (kanjiRatio > 0.18 ? 2 : kanjiRatio > 0.08 ? 1 : 0) + (len > 90 ? 2 : len > 45 ? 1 : 0)));
    const register = Math.min(5, Math.max(1, 1 + Math.min(4, politeMarks)));

    const total = task + fluency + range + register;
    return {
      method: "本地 Can-Do 評估器",
      task, fluency, range, register,
      total,
      estimatedLevel: mapScore20ToCEFR(total),
      transcript: text,
      feedback: state.lang === "ja"
        ? `ローカルCan-Do分析（発話長 ${len} 文字／接続表現 ${connectors} 回／丁寧表現 ${politeMarks} 回）。AI評価サーバーへ接続できる環境では、意味・文法・配慮表現の詳細フィードバックが自動生成されます。`
        : `本地 Can-Do 啟發式分析（轉寫 ${len} 字／邏輯接續 ${connectors} 次／禮貌敬體標記 ${politeMarks} 次）。於連線 AI 口說評分伺服器時，將自動提供更精細的語意、文法與配慮表現講評。`
    };
  }

  function mapScore20ToCEFR(score20) {
    if (score20 <= 5) return "Pre-A1";
    if (score20 <= 8) return "A1";
    if (score20 <= 11) return "A2";
    if (score20 <= 14) return "B1";
    if (score20 <= 16) return "B2";
    if (score20 <= 18) return "C1";
    return "C2";
  }

  async function evaluateSpeakingWithGeminiOrLocal(transcript, taskObj) {
    if (!isCurrentUserAllowedForAI()) {
      const localRes = evaluateSpeakingLocalCanDo(transcript);
      localRes.feedback = `（AI 評分僅限 @${REQUIRED_AI_DOMAIN} 帳號使用，已改用本地評估）${localRes.feedback}`;
      return localRes;
    }
    try {
      const data = await callBackendAPI("/api/ai/evaluate-speaking", {
        transcript,
        levelLabel: taskObj.levelLabel,
        canDo: taskObj.ja.canDo,
        taskPrompt: taskObj.ja.prompt
      });
      const r = data.evaluation || {};
      const clamp = (n) => Math.min(5, Math.max(1, Math.round(Number(n) || 1)));
      const task = clamp(r.task), fluency = clamp(r.fluency), range = clamp(r.range), register = clamp(r.register);
      const total = task + fluency + range + register;
      return {
        method: data.source || "後端 AI 評分",
        task, fluency, range, register,
        total,
        estimatedLevel: r.estimatedLevel || mapScore20ToCEFR(total),
        transcript,
        feedback: state.lang === "ja" ? (r.feedbackJa || r.feedbackZh) : (r.feedbackZh || r.feedbackJa)
      };
    } catch (err) {
      console.warn("Backend speaking eval failed, using local fallback:", err);
      const fallback = evaluateSpeakingLocalCanDo(transcript);
      fallback.feedback = `（後端 AI 暫無法使用：${err.message}；已自動切換為本地評估）${fallback.feedback}`;
      return fallback;
    }
  }

  /* ------------------------------------------------------------------------
     10. 改良版加權細分級演算法（筆試 + 口說 Can-Do + 一致性指標）
     ------------------------------------------------------------------------ */
  const SUBLEVEL_SCALE = [
    { code: "Pre-A1", min: 0, max: 14, jlpt: "Pre-N5", zh: "入門準備階段（Pre-A1）", ja: "入門準備段階（Pre-A1）" },
    { code: "A1.1", min: 15, max: 24, jlpt: "N5 基礎", zh: "基礎使用者（入門下 A1.1）", ja: "基礎段階（入門下 A1.1）" },
    { code: "A1.2", min: 25, max: 34, jlpt: "約 N5", zh: "基礎使用者（入門上 A1.2）", ja: "基礎段階（入門上 A1.2）" },
    { code: "A2.1", min: 35, max: 43, jlpt: "N4 基礎", zh: "基礎使用者（初級下 A2.1）", ja: "基礎段階（初級下 A2.1）" },
    { code: "A2.2", min: 44, max: 52, jlpt: "約 N4", zh: "基礎使用者（初級上 A2.2）", ja: "基礎段階（初級上 A2.2）" },
    { code: "B1.1", min: 53, max: 60, jlpt: "N3 基礎", zh: "獨立使用者（中級下 B1.1）", ja: "自立段階（中級下 B1.1）" },
    { code: "B1.2", min: 61, max: 68, jlpt: "約 N3", zh: "獨立使用者（中級上 B1.2）", ja: "自立段階（中級上 B1.2）" },
    { code: "B2.1", min: 69, max: 75, jlpt: "N2 基礎", zh: "獨立使用者（中高級下 B2.1）", ja: "自立段階（中上級下 B2.1）" },
    { code: "B2.2", min: 76, max: 82, jlpt: "約 N2–N1", zh: "獨立使用者（中高級上 B2.2）", ja: "自立段階（中上級上 B2.2）" },
    { code: "C1.1", min: 83, max: 88, jlpt: "約 N1", zh: "熟練使用者（流利下 C1.1）", ja: "熟達段階（上級下 C1.1）" },
    { code: "C1.2", min: 89, max: 94, jlpt: "N1 高分", zh: "熟練使用者（流利上 C1.2）", ja: "熟達段階（上級上 C1.2）" },
    { code: "C2", min: 95, max: 100, jlpt: "超越 N1", zh: "熟練使用者（精通 C2）", ja: "熟達段階（熟達 C2）" }
  ];

  function scoreToSublevelObj(score100) {
    const s = Math.max(0, Math.min(100, Math.round(score100)));
    return SUBLEVEL_SCALE.find((item) => s >= item.min && s <= item.max) || SUBLEVEL_SCALE[0];
  }

  function evaluateWrittenWeighted(questions, answers) {
    const byLevel = { A1: 0, A2: 0, B1: 0, B2: 0, C1: 0, C2: 0 };
    const totalByLevel = { A1: 0, A2: 0, B1: 0, B2: 0, C1: 0, C2: 0 };
    let totalCorrect = 0;
    let weightedEarned = 0;
    let weightedMax = 0;

    questions.forEach((q, idx) => {
      const w = LEVEL_WEIGHTS[q.level] || 1.0;
      weightedMax += w;
      totalByLevel[q.level] += 1;
      if (answers[idx] === q.answer) {
        byLevel[q.level] += 1;
        totalCorrect += 1;
        weightedEarned += w;
      }
    });

    const rawPct = Math.round((totalCorrect / questions.length) * 100);
    const weightedPct = Math.round((weightedEarned / weightedMax) * 100);

    // Guttman 作答一致性指標（檢查低階正確率是否合理高於高階正確率）
    const levelRates = LEVEL_ORDER.map((lvl) => (totalByLevel[lvl] ? byLevel[lvl] / totalByLevel[lvl] : 0));
    let inversions = 0;
    let pairs = 0;
    for (let i = 0; i < levelRates.length; i++) {
      for (let j = i + 1; j < levelRates.length; j++) {
        pairs += 1;
        if (levelRates[j] > levelRates[i] + 0.34) inversions += 1;
      }
    }
    const consistency = Number(Math.max(0.35, 1 - inversions / pairs).toFixed(2));

    return { totalCorrect, total: questions.length, rawPct, weightedPct, byLevel, totalByLevel, consistency };
  }

  function buildFinalIntegratedResult(writtenEval, speakingEval) {
    const settings = loadSettings();
    const wWeight = Number(settings.writtenWeight) || 0.6;
    const sWeight = 1 - wWeight;

    const speakingPct = speakingEval ? Math.round((speakingEval.total / 20) * 100) : null;
    const compositeScore = speakingPct !== null
      ? Math.round(writtenEval.weightedPct * wWeight + speakingPct * sWeight)
      : writtenEval.weightedPct;

    const sub = scoreToSublevelObj(compositeScore);
    const majorLevel = sub.code.split(".")[0]; // e.g. B1.2 -> B1, Pre-A1 -> Pre-A1

    const confLabel = writtenEval.consistency >= 0.85
      ? (state.lang === "ja" ? "高" : "高")
      : writtenEval.consistency >= 0.65
        ? (state.lang === "ja" ? "中" : "中")
        : (state.lang === "ja" ? "低（再測推奨）" : "偏低（建議複測）");

    return {
      reportId: generateReportId(),
      dateStr: new Date().toLocaleString(state.lang === "ja" ? "ja-JP" : "zh-TW", {
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
      }),
      subLevel: sub.code,
      majorLevel: majorLevel === "Pre-A1" ? "Pre-A1" : majorLevel,
      levelName: state.lang === "ja" ? sub.ja : sub.zh,
      jlptRef: sub.jlpt,
      compositeScore,
      written: writtenEval,
      speaking: speakingEval,
      confLabel: `${confLabel} (${writtenEval.consistency})`,
      scopeLabel: speakingEval
        ? (state.lang === "ja" ? `筆記 ${Math.round(wWeight * 100)}% ＋ 口頭 ${Math.round(sWeight * 100)}%` : `筆試 ${Math.round(wWeight * 100)}% ＋ 口說 ${Math.round(sWeight * 100)}%`)
        : (state.lang === "ja" ? "筆記のみ暫定判定" : "僅筆試暫定評定"),
      questionsSnapshot: state.quiz.questions,
      answersSnapshot: [...state.quiz.answers]
    };
  }

  /* ------------------------------------------------------------------------
     11. UI 渲染：語言、時間軸、步驟、級別表、測驗、報告
     ------------------------------------------------------------------------ */
  function applyLanguage(lang) {
    state.lang = lang;
    localStorage.setItem(STORAGE_KEYS.LANG, lang);
    document.documentElement.lang = lang;
    document.title = t("pageTitle");

    document.querySelectorAll(".lang-btn").forEach((btn) => {
      const isActive = btn.dataset.lang === lang;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
    });

    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const val = I18N[lang][el.dataset.i18n];
      if (typeof val === "string") el.textContent = val;
    });

    renderTimeline();
    renderStepper();
    renderLevelSection();
    populateSpeakingTaskSelect();
    renderAuthOrDashboard();
    if (state.quiz.active && !document.getElementById("quizActiveBox").hidden) {
      renderCurrentQuestion();
    } else if (state.lastResult && !document.getElementById("quizResultBox").hidden) {
      renderResultBox(state.lastResult);
    }
    if (state.teacherUnlocked) renderTeacherDashboard();
  }

  function renderTimeline() {
    document.getElementById("originTimeline").innerHTML = TIMELINE_DATA.map((item) => {
      const txt = item[state.lang];
      return `<article class="timeline-item ${item.highlight ? "highlight" : ""}">
        <span class="timeline-year">${escapeHtml(item.year)}</span>
        <h3>${escapeHtml(txt.title)}</h3>
        <p>${escapeHtml(txt.desc)}</p>
      </article>`;
    }).join("");
  }

  function renderStepper() {
    const tabsEl = document.getElementById("stepperTabs");
    tabsEl.innerHTML = STEPS_DATA.map((step, idx) => {
      const s = step[state.lang];
      const active = idx === state.currentStep;
      return `<button type="button" class="step-tab ${active ? "active" : ""}" role="tab" aria-selected="${active}" data-step-index="${idx}">
        <span class="step-num">${idx + 1}</span>
        <span class="step-tab-label">${escapeHtml(s.tabTitle)}</span>
      </button>`;
    }).join("");

    const d = STEPS_DATA[state.currentStep][state.lang];
    document.getElementById("stepperPanel").innerHTML = `
      <h3 class="step-panel-title">${escapeHtml(d.title)}</h3>
      <p class="step-panel-lead">${escapeHtml(d.lead)}</p>
      <div class="step-cards-grid">${d.cards.map((c) => `<div class="step-mini-card"><h4>${escapeHtml(c.title)}</h4><p>${escapeHtml(c.body)}</p></div>`).join("")}</div>
    `;
    document.getElementById("stepProgressText").textContent = `Step ${state.currentStep + 1} / ${STEPS_DATA.length}`;
    document.getElementById("prevStepBtn").disabled = state.currentStep === 0;
    document.getElementById("nextStepBtn").textContent = state.currentStep === STEPS_DATA.length - 1 ? t("btnGoTestFromStep") : t("btnNextStep");

    tabsEl.querySelectorAll(".step-tab").forEach((btn) => {
      btn.addEventListener("click", () => { state.currentStep = Number(btn.dataset.stepIndex); renderStepper(); });
    });
  }

  function renderLevelSection() {
    const selEl = document.getElementById("levelSelector");
    selEl.innerHTML = LEVEL_ORDER.map((lvl) => {
      const active = lvl === state.selectedLevel;
      return `<button type="button" class="level-btn ${active ? "active" : ""}" role="tab" aria-selected="${active}" data-level="${lvl}">
        <strong>${lvl}</strong><span>${escapeHtml(LEVEL_DATA[lvl][state.lang].short)}</span>
      </button>`;
    }).join("");

    const a = LEVEL_DATA[state.selectedLevel];
    const d = a[state.lang];
    const labels = state.lang === "ja"
      ? { lr: "受容（聞く・読む）", sw: "産出（話す・書く）", inter: "やり取り（対話・配慮）", focus: "日本語学習の焦点" }
      : { lr: "理解（聽解・讀解）", sw: "產出（口說・書寫）", inter: "互動（對話・敬語）", focus: "日語學習重點" };

    document.getElementById("levelDetailCard").innerHTML = `
      <div class="level-detail-top">
        <div><h3>${escapeHtml(d.title)}</h3><p class="muted">${escapeHtml(d.summary)}</p></div>
        <span class="jlpt-pill">${escapeHtml(state.lang === "ja" ? a.jlptJa : a.jlpt)}</span>
      </div>
      <div class="cando-grid">
        <div class="cando-box"><h4>${labels.lr}</h4><p>${escapeHtml(d.listenRead)}</p></div>
        <div class="cando-box"><h4>${labels.sw}</h4><p>${escapeHtml(d.speakWrite)}</p></div>
        <div class="cando-box"><h4>${labels.inter}</h4><p>${escapeHtml(d.interaction)}</p></div>
        <div class="cando-box"><h4>${labels.focus}</h4><p>${escapeHtml(d.focus)}</p></div>
      </div>`;

    selEl.querySelectorAll(".level-btn").forEach((btn) => {
      btn.addEventListener("click", () => { state.selectedLevel = btn.dataset.level; renderLevelSection(); });
    });
  }

  function updateLocalStats() {
    const users = Object.values(loadUsers());
    const totalRecords = users.reduce((sum, u) => sum + (u.history ? u.history.length : 0), 0);
    document.getElementById("statAccountCount").textContent = String(users.length);
    document.getElementById("statRecordCount").textContent = String(totalRecords);
  }

  function renderAuthOrDashboard() {
    updateLocalStats();
    const authView = document.getElementById("authView");
    const dashboardView = document.getElementById("dashboardView");
    const headerUserBtn = document.getElementById("headerUserBtn");

    if (!state.currentUser) {
      authView.hidden = false;
      dashboardView.hidden = true;
      const sGate = document.getElementById("studioLoginGate");
      const sWork = document.getElementById("studioWorkspace");
      if (sGate) sGate.hidden = false;
      if (sWork) sWork.hidden = true;
      headerUserBtn.textContent = t("headerLoginBtn");
      headerUserBtn.classList.remove("logged-in");
      return;
    }

    const user = loadUsers()[state.currentUser];
    if (!user) {
      state.currentUser = null;
      localStorage.removeItem(STORAGE_KEYS.SESSION);
      renderAuthOrDashboard();
      return;
    }

    authView.hidden = true;
    dashboardView.hidden = false;
    const sGate = document.getElementById("studioLoginGate");
    const sWork = document.getElementById("studioWorkspace");
    if (sGate) sGate.hidden = true;
    if (sWork) sWork.hidden = false;

    const latest = user.history && user.history.length > 0 ? user.history[0].subLevel || user.history[0].level : t("notTestedYet");
    headerUserBtn.textContent = `${user.displayName} (${latest})`;
    headerUserBtn.classList.add("logged-in");

    document.getElementById("studentAvatar").textContent = user.displayName.charAt(0).toUpperCase();
    document.getElementById("studentNameHeading").textContent = user.displayName;
    document.getElementById("studentSubMeta").textContent = `${t("accountLabel")}：${user.username}（${user.authType || "學校帳號"}） ｜ ${t("latestLevelLabel")}：${latest}`;

    const dashPill = document.getElementById("dashGeminiPill");
    if (dashPill && dashPill.textContent.startsWith("Gemini:")) {
      dashPill.textContent = "AI: Gemma 4 (MCU 專屬)";
    }
    const adminBtn = document.getElementById("adminPortalQuickBtn");
    if (adminBtn) {
      adminBtn.hidden = false;
      adminBtn.className = isAdminUser() ? "btn btn-accent btn-sm" : "btn btn-outline btn-sm";
      adminBtn.textContent = isAdminUser() ? "進入教師控制介面 ↗" : "教師入口 ↗";
    }

    renderHistoryTable(user.history || []);
    updateWritingDifficultyBadges(user.creativeHistory || []);
    renderCreativeHistoryTable(user.creativeHistory || []);
  }

  function renderHistoryTable(history) {
    const tbody = document.getElementById("historyTableBody");
    if (!history.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted">${escapeHtml(t("noHistory"))}</td></tr>`;
      return;
    }
    tbody.innerHTML = history.map((rec) => {
      const detailStr = LEVEL_ORDER.map((lvl) => `${lvl}:${rec.byLevel?.[lvl] ?? 0}/${rec.totalByLevel?.[lvl] ?? 3}`).join(" ");
      const speakText = rec.speaking ? `${rec.speaking.total}/20 (${rec.speaking.estimatedLevel})` : "—";
      const syncBadge = rec.syncedToCloud
        ? `<span class="status-ok" style="font-weight:700;">✔ 雲端＋本地</span>`
        : `<span class="muted">⏳ 僅本地（待同步）</span>`;
      return `<tr>
        <td>${escapeHtml(rec.dateStr)}</td>
        <td><span class="level-tag-sm">${escapeHtml(rec.subLevel || rec.level)}</span></td>
        <td>${rec.correct}/${rec.total} (${rec.weightedPct ?? rec.pct}%)</td>
        <td>${escapeHtml(speakText)}</td>
        <td><code>${escapeHtml(detailStr)}</code></td>
        <td>${syncBadge}</td>
      </tr>`;
    }).join("");
  }

  function resetQuizPanelsToIntro() {
    document.getElementById("quizIntroBox").hidden = false;
    document.getElementById("quizActiveBox").hidden = true;
    document.getElementById("speakingActiveBox").hidden = true;
    document.getElementById("quizResultBox").hidden = true;
  }

  async function fetchMergedReviewedPool() {
    const core = (Array.isArray(window.CURATED_QUESTION_BANK) && window.CURATED_QUESTION_BANK.length)
      ? window.CURATED_QUESTION_BANK.map((q) => ({ ...q, source: "curated" }))
      : QUESTION_BANK.map((q) => ({ ...q, source: "curated" }));

    let cloudReviewed = [];
    if (fb.enabled && fb.db && fb.currentUid) {
      try {
        const snap = await fb.db.collection("questions").get();
        snap.forEach((doc) => {
          const d = doc.data();
          if (d && d.prompt && Array.isArray(d.options) && d.options.length === 4) {
            cloudReviewed.push({ id: doc.id, ...d, source: "ai_reviewed" });
          }
        });
      } catch (err) {
        console.warn("Firestore questions fetch skipped:", err);
      }
    }
    return { core, cloudReviewed, combined: [...core, ...cloudReviewed] };
  }

  function buildStratifiedQuizFromPool(pool) {
    const selected = [];
    for (const lvl of LEVEL_ORDER) {
      const levelPool = shuffleArray(pool.filter((q) => q.level === lvl));
      const picked = levelPool.slice(0, 3);
      picked.forEach((q) => {
        const optionPairs = q.options.map((text, idx) => ({ text, isCorrect: idx === Number(q.answer) }));
        const shuffledPairs = shuffleArray(optionPairs);
        selected.push({
          ...q,
          options: shuffledPairs.map((p) => p.text),
          answer: Math.max(0, shuffledPairs.findIndex((p) => p.isCorrect))
        });
      });
    }
    return shuffleArray(selected);
  }

  async function startQuiz() {
    const prepEl = document.getElementById("quizPrepareStatus");
    state.quiz.includeSpeaking = document.getElementById("optIncludeSpeaking").checked;
    const isJa = state.lang === "ja";
    const startBtn = document.getElementById("startQuizBtn");
    const retakeBtn = document.getElementById("retakeQuizBtn");
    if (startBtn) startBtn.disabled = true;
    if (retakeBtn) retakeBtn.disabled = true;

    try {
      showLoading(
        isJa ? "審査済み問題バンクを準備中…" : "正在準備高鑑別度亂序測驗…",
        isJa ? "60問のコア校正バンク＋Firestore公開問題を読み込んでいます…" : "正在載入 60 題校正核心題庫 ＋ 雲端教師審查 AI 題…",
        35
      );
      const { core, cloudReviewed, combined } = await fetchMergedReviewedPool();
      updateLoading(
        isJa ? "A1〜C2 から層化抽出・シャッフル中…" : `已載入 ${core.length} 題校正題庫 ＋ ${cloudReviewed.length} 題雲端 AI 審查題，正在洗牌抽題…`,
        80
      );
      await sleep(220);

      const questions = buildStratifiedQuizFromPool(combined);
      const hasAiReviewed = questions.some((q) => q.source === "ai_reviewed");
      const questionSourceLabel = hasAiReviewed ? "校正＋教師審查AI題" : "校正核心題庫(60題)";

      prepEl.hidden = false;
      prepEl.textContent = `✔ 已從 ${core.length} 題核心校正題庫 ＋ ${cloudReviewed.length} 題教師審查 AI 題中，亂序抽出 ${questions.length} 題！`;

      state.quiz.active = true;
      state.quiz.index = 0;
      state.quiz.questions = questions;
      state.quiz.questionSourceLabel = questionSourceLabel;
      state.quiz.answers = new Array(questions.length).fill(null);
      state.quiz.writtenEval = null;
      state.lastResult = null;

      document.getElementById("quizIntroBox").hidden = true;
      document.getElementById("quizResultBox").hidden = true;
      document.getElementById("speakingActiveBox").hidden = true;
      document.getElementById("quizActiveBox").hidden = false;
      renderCurrentQuestion();

      updateLoading(isJa ? "準備完了！第1問へ移動します" : "準備完成！即將進入第 1 題", 100);
      await sleep(180);
    } finally {
      hideLoading();
      if (startBtn) startBtn.disabled = false;
      if (retakeBtn) retakeBtn.disabled = false;
    }

    document.getElementById("quizActiveBox").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderCurrentQuestion() {
    const q = state.quiz.questions[state.quiz.index];
    const total = state.quiz.questions.length;
    const selectedIdx = state.quiz.answers[state.quiz.index];

    document.getElementById("quizCounter").textContent = I18N[state.lang].questionCounter(state.quiz.index + 1, total);
    document.getElementById("quizLevelBadge").textContent = q.level;
    document.getElementById("quizSourceBadge").textContent = q.source === "ai_reviewed" ? "教師審查 AI 題" : "校正核心題庫";
    document.getElementById("quizSkillBadge").textContent = q.skill[state.lang];
    document.getElementById("quizProgressBar").style.width = `${Math.round(((state.quiz.index + 1) / total) * 100)}%`;
    document.getElementById("quizCanDo").textContent = q.canDo[state.lang];
    document.getElementById("quizPrompt").textContent = q.prompt;

    const keys = ["A", "B", "C", "D"];
    const optionsEl = document.getElementById("quizOptions");
    optionsEl.innerHTML = q.options.map((opt, idx) => {
      const sel = selectedIdx === idx;
      return `<button type="button" class="option-btn ${sel ? "selected" : ""}" role="radio" aria-checked="${sel}" data-opt-index="${idx}">
        <span class="option-key">${keys[idx]}</span><span>${escapeHtml(opt)}</span>
      </button>`;
    }).join("");

    optionsEl.querySelectorAll(".option-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.quiz.answers[state.quiz.index] = Number(btn.dataset.optIndex);
        renderCurrentQuestion();
      });
    });

    const prevBtn = document.getElementById("quizPrevBtn");
    const nextBtn = document.getElementById("quizNextBtn");
    const submitBtn = document.getElementById("quizSubmitBtn");
    prevBtn.disabled = state.quiz.index === 0;
    const isLast = state.quiz.index === total - 1;
    const allAnswered = state.quiz.answers.every((a) => a !== null);
    nextBtn.hidden = isLast;
    nextBtn.disabled = selectedIdx === null;
    submitBtn.hidden = !isLast;
    submitBtn.disabled = !allAnswered;
  }

  function finalizeAndSaveResult(speakingEval) {
    const result = buildFinalIntegratedResult(state.quiz.writtenEval, speakingEval);
    state.quiz.active = false;
    state.lastResult = result;

    const users = loadUsers();
    let savedRec = null;
    if (state.currentUser && users[state.currentUser]) {
      users[state.currentUser].history = users[state.currentUser].history || [];
      savedRec = {
        reportId: result.reportId,
        dateStr: result.dateStr,
        subLevel: result.subLevel,
        level: result.majorLevel,
        questionSource: state.quiz.questionSourceLabel || "本地題目",
        correct: result.written.totalCorrect,
        total: result.written.total,
        pct: result.written.rawPct,
        weightedPct: result.written.weightedPct,
        consistency: result.written.consistency,
        byLevel: result.written.byLevel,
        totalByLevel: result.written.totalByLevel,
        speaking: result.speaking ? {
          method: result.speaking.method,
          task: result.speaking.task,
          fluency: result.speaking.fluency,
          range: result.speaking.range,
          register: result.speaking.register,
          total: result.speaking.total,
          estimatedLevel: result.speaking.estimatedLevel,
          feedback: result.speaking.feedback,
          transcript: result.speaking.transcript
        } : null
      };
      users[state.currentUser].history.unshift(savedRec);
      saveUsers(users);
      // 若已啟用 Firebase，同步寫入 Cloud Firestore
      syncAssessmentToFirestore(users[state.currentUser], savedRec);
    }

    document.getElementById("quizActiveBox").hidden = true;
    document.getElementById("speakingActiveBox").hidden = true;
    document.getElementById("quizResultBox").hidden = false;
    document.getElementById("answerReviewBox").hidden = true;

    renderResultBox(result);
    renderAuthOrDashboard();
    if (state.teacherUnlocked) renderTeacherDashboard();
  }

  function renderResultBox(result) {
    const user = state.currentUser ? loadUsers()[state.currentUser] : null;
    document.getElementById("reportCandidateMeta").textContent = user
      ? `受測者：${user.displayName}（${user.username}） ｜ 測驗時間：${result.dateStr}`
      : `測驗時間：${result.dateStr}`;
    document.getElementById("reportIdCode").textContent = result.reportId;

    document.getElementById("resultLevelCode").textContent = result.subLevel;
    document.getElementById("resultLevelName").textContent = result.levelName;
    document.getElementById("resultScopeBadge").textContent = result.scopeLabel;

    document.getElementById("resultWrittenScore").textContent = `${result.written.weightedPct}%`;
    document.getElementById("resultSpeakingScore").textContent = result.speaking ? `${result.speaking.total} / 20` : "未施測";
    document.getElementById("resultConfidence").textContent = result.confLabel;
    document.getElementById("resultJlptRef").textContent = result.jlptRef;

    document.getElementById("resultScoreText").textContent = I18N[state.lang].scoreSummary(
      result.written.totalCorrect, result.written.total, result.written.rawPct, result.written.weightedPct
    );
    document.getElementById("resultFeedback").textContent = result.speaking
      ? `綜合評定指數：${result.compositeScore} / 100（已整合筆試加權與口說 Can-Do 表現）。`
      : `暫定綜合指數：${result.compositeScore} / 100（本次尚未施測口說，建議補測口說 Can-Do 以取得完整 CEFR 評估）。`;

    document.getElementById("levelBreakdownBars").innerHTML = LEVEL_ORDER.map((lvl) => {
      const score = result.written.byLevel[lvl] || 0;
      const tot = result.written.totalByLevel[lvl] || 3;
      const pct = Math.round((score / tot) * 100);
      const cls = pct >= 66 ? "" : pct >= 33 ? "partial" : "low";
      return `<div class="bar-card">
        <div class="bar-level">${lvl}</div>
        <div class="bar-track"><div class="bar-fill ${cls}" style="width:${pct}%"></div></div>
        <div class="bar-score">${score} / ${tot} (${pct}%)</div>
      </div>`;
    }).join("");

    // 口說明細
    const spSec = document.getElementById("speakingResultSection");
    if (result.speaking) {
      spSec.hidden = false;
      document.getElementById("speakingEvalMethodBadge").textContent = result.speaking.method;
      document.getElementById("speakingRubricScores").innerHTML = [
        { label: t("rubricDim1"), val: result.speaking.task },
        { label: t("rubricDim2"), val: result.speaking.fluency },
        { label: t("rubricDim3"), val: result.speaking.range },
        { label: t("rubricDim4"), val: result.speaking.register }
      ].map((d) => `<div class="rubric-score-card"><strong>${escapeHtml(d.label)}</strong><div class="rs-val">${d.val} / 5</div></div>`).join("");
      document.getElementById("speakingFeedbackText").textContent = result.speaking.feedback;
      document.getElementById("speakingTranscriptDisplay").textContent = result.speaking.transcript;
    } else {
      spSec.hidden = true;
    }

    // 逐題詳解
    const keys = ["A", "B", "C", "D"];
    document.getElementById("reviewList").innerHTML = result.questionsSnapshot.map((q, idx) => {
      const userAns = result.answersSnapshot[idx];
      const ok = userAns === q.answer;
      return `<article class="review-item ${ok ? "" : "wrong"}">
        <div class="review-head">
          <span>Q${idx + 1} · [${q.level}] ${escapeHtml(q.skill[state.lang])} (${q.source === "ai_reviewed" ? "教師審查AI題" : "校正核心題庫"})</span>
          <span class="${ok ? "status-ok" : "status-no"}">${ok ? t("correctBadge") : t("wrongBadge")}</span>
        </div>
        <p class="review-q" lang="ja">${escapeHtml(q.prompt)}</p>
        <p class="review-ans" lang="ja"><strong>${escapeHtml(t("yourChoice"))}：</strong>${userAns !== null ? `${keys[userAns]}. ${escapeHtml(q.options[userAns])}` : "-"}
          ${!ok ? `<br><strong>${escapeHtml(t("correctChoice"))}：</strong>${keys[q.answer]}. ${escapeHtml(q.options[q.answer])}` : ""}
        </p>
        <p class="review-exp"><strong>${escapeHtml(t("explanationLabel"))}：</strong>${escapeHtml(q.explanation[state.lang])}</p>
      </article>`;
    }).join("");
  }

  /* ------------------------------------------------------------------------
     12. CSV 匯出 & 教師管理檢視後台
     ------------------------------------------------------------------------ */
  function exportAllRecordsToCSV() {
    const users = Object.values(loadUsers());
    const rows = [[
      "ReportID", "AccountID", "DisplayName", "AuthType", "Background", "DateTime",
      "CEFR_SubLevel", "CEFR_MajorLevel", "WrittenCorrect", "WrittenTotal", "WrittenWeighted(%)", "Consistency",
      "SpeakingTotal(/20)", "Task(/5)", "Fluency(/5)", "Range(/5)", "Register(/5)", "SpeakingLevel",
      "A1", "A2", "B1", "B2", "C1", "C2"
    ]];

    users.forEach((u) => {
      (u.history || []).forEach((h) => {
        rows.push([
          h.reportId || "", u.username, u.displayName, u.authType || "本地帳號", u.background || "", h.dateStr,
          h.subLevel || h.level, h.level, h.correct, h.total, h.weightedPct ?? h.pct, h.consistency ?? "",
          h.speaking?.total ?? "", h.speaking?.task ?? "", h.speaking?.fluency ?? "", h.speaking?.range ?? "", h.speaking?.register ?? "", h.speaking?.estimatedLevel ?? "",
          h.byLevel?.A1 ?? 0, h.byLevel?.A2 ?? 0, h.byLevel?.B1 ?? 0, h.byLevel?.B2 ?? 0, h.byLevel?.C1 ?? 0, h.byLevel?.C2 ?? 0
        ]);
      });
    });

    if (rows.length === 1) { alert(t("noCsvData")); return; }

    const csv = "\uFEFF" + rows.map((r) => r.map((c) => `"${String(c).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `CEFR_Japanese_Research_Records_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function renderTeacherDashboard() {
    const users = Object.values(loadUsers());
    const allRecords = [];
    users.forEach((u) => {
      (u.history || []).forEach((h, hIdx) => {
        allRecords.push({ user: u, rec: h, recKey: `${u.username.toLowerCase()}::${hIdx}` });
      });
    });

    const totalTests = allRecords.length;
    const avgWritten = totalTests ? Math.round(allRecords.reduce((s, r) => s + (r.rec.weightedPct ?? r.rec.pct), 0) / totalTests) : 0;
    const speakCount = allRecords.filter((r) => Boolean(r.rec.speaking)).length;
    const speakRate = totalTests ? Math.round((speakCount / totalTests) * 100) : 0;

    document.getElementById("tStatStudents").textContent = String(users.length);
    document.getElementById("tStatTests").textContent = String(totalTests);
    document.getElementById("tStatAvg").textContent = `${avgWritten}%`;
    document.getElementById("tStatSpeakRate").textContent = `${speakRate}%`;

    // 班級 CEFR 分佈圖
    const distKeys = ["Pre-A1", "A1", "A2", "B1", "B2", "C1", "C2"];
    const distCounts = Object.fromEntries(distKeys.map((k) => [k, 0]));
    allRecords.forEach((r) => {
      const m = r.rec.level || "Pre-A1";
      distCounts[distKeys.includes(m) ? m : "Pre-A1"] += 1;
    });
    const maxCount = Math.max(1, ...Object.values(distCounts));

    document.getElementById("teacherDistChart").innerHTML = distKeys.map((k) => {
      const cnt = distCounts[k];
      const hPct = Math.round((cnt / maxCount) * 100);
      return `<div class="dist-col">
        <span class="dist-count">${cnt}</span>
        <div class="dist-bar-wrap"><div class="dist-bar" style="height:${hPct}%"></div></div>
        <span class="dist-label">${k}</span>
      </div>`;
    }).join("");

    // 搜尋與篩選表格
    const q = (document.getElementById("teacherSearchInput").value || "").trim().toLowerCase();
    const lvlFilter = document.getElementById("teacherLevelFilter").value;
    const filtered = allRecords.filter(({ user, rec }) => {
      const matchText = !q || user.displayName.toLowerCase().includes(q) || user.username.toLowerCase().includes(q);
      const matchLvl = lvlFilter === "ALL" || rec.level === lvlFilter;
      return matchText && matchLvl;
    });

    const tbody = document.getElementById("teacherTableBody");
    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="muted">目前沒有符合篩選條件的測驗紀錄。</td></tr>`;
    } else {
      tbody.innerHTML = filtered.map(({ user, rec, recKey }) => `<tr>
        <td><strong>${escapeHtml(user.displayName)}</strong><br><small class="muted">${escapeHtml(user.username)}</small></td>
        <td>${escapeHtml(user.authType || "本地帳號")}</td>
        <td>${escapeHtml(rec.dateStr)}</td>
        <td><span class="level-tag-sm">${escapeHtml(rec.subLevel || rec.level)}</span></td>
        <td>${rec.weightedPct ?? rec.pct}% (${rec.correct}/${rec.total})</td>
        <td>${rec.speaking ? `${rec.speaking.total}/20 (${rec.speaking.estimatedLevel})` : "—"}</td>
        <td><button type="button" class="btn btn-outline btn-sm teacher-view-btn" data-rec-key="${escapeHtml(recKey)}">檢視報告</button></td>
      </tr>`).join("");

      tbody.querySelectorAll(".teacher-view-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const hit = filtered.find((x) => x.recKey === btn.dataset.recKey);
          if (!hit) return;
          openTeacherDetailDrawer(hit.user, hit.rec);
        });
      });
    }

    // 填入系統設定值
    const settings = loadSettings();
    document.getElementById("setGoogleClientId").value = settings.googleClientId || "";
    document.getElementById("setAllowedDomain").value = settings.allowedDomains || "";
    document.getElementById("setWrittenWeight").value = String(settings.writtenWeight || 0.6);
    const fbCfgBox = document.getElementById("setFirebaseConfigJson");
    if (fbCfgBox) {
      const activeCfg = getActiveFirebaseConfig();
      fbCfgBox.value = activeCfg ? JSON.stringify(activeCfg, null, 2) : "";
    }
  }

  function openTeacherDetailDrawer(user, rec) {
    const drawer = document.getElementById("teacherDetailDrawer");
    drawer.hidden = false;
    document.getElementById("teacherDetailTitle").textContent = `${user.displayName}（${user.username}）— ${rec.subLevel || rec.level}`;
    const spHtml = rec.speaking
      ? `<div class="speaking-feedback-box" style="margin-top:0.85rem;">
           <p><strong>口說 Can-Do (${escapeHtml(rec.speaking.method)})：</strong>總分 ${rec.speaking.total}/20（課題 ${rec.speaking.task}｜流暢 ${rec.speaking.fluency}｜語彙文法 ${rec.speaking.range}｜語用敬語 ${rec.speaking.register}）</p>
           <p style="margin-top:0.4rem;"><strong>評語：</strong>${escapeHtml(rec.speaking.feedback)}</p>
           <p class="muted" style="margin-top:0.4rem;"><strong>轉寫：</strong><span lang="ja">${escapeHtml(rec.speaking.transcript)}</span></p>
         </div>`
      : `<p class="muted" style="margin-top:0.75rem;">此筆紀錄未包含口說 Can-Do 實測。</p>`;

    document.getElementById("teacherDetailContent").innerHTML = `
      <p><strong>報告編號：</strong><code>${escapeHtml(rec.reportId || "—")}</code> ｜ <strong>時間：</strong>${escapeHtml(rec.dateStr)} ｜ <strong>一致性：</strong>${escapeHtml(rec.consistency ?? "—")}</p>
      <p><strong>筆試表現：</strong>答對 ${rec.correct}/${rec.total}（加權 ${rec.weightedPct ?? rec.pct}%）｜ 各級：${LEVEL_ORDER.map((l) => `${l}:${rec.byLevel?.[l] ?? 0}`).join(" / ")}</p>
      ${spHtml}
    `;
    drawer.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  /* ------------------------------------------------------------------------
     13. 事件綁定與初始化
     ------------------------------------------------------------------------ */
  function bindEvents() {
    document.querySelectorAll(".lang-btn").forEach((btn) => btn.addEventListener("click", () => applyLanguage(btn.dataset.lang)));
    document.getElementById("headerUserBtn").addEventListener("click", () => document.getElementById("assessment").scrollIntoView({ behavior: "smooth" }));

    document.getElementById("prevStepBtn").addEventListener("click", () => { if (state.currentStep > 0) { state.currentStep--; renderStepper(); } });
    document.getElementById("nextStepBtn").addEventListener("click", () => {
      if (state.currentStep < STEPS_DATA.length - 1) { state.currentStep++; renderStepper(); }
      else document.getElementById("assessment").scrollIntoView({ behavior: "smooth" });
    });

    // Firebase 登入 / 註冊頁籤切換
    const loginPanel = document.getElementById("loginPanel");
    const loginForm = document.getElementById("loginForm");
    const registerForm = document.getElementById("registerForm");
    document.querySelectorAll(".auth-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        const mode = tab.dataset.authTab;
        if (!mode) return; // 例如「教師入口 ↗」為一般連結，直接跳轉至 teacher.html
        document.querySelectorAll(".auth-tab").forEach((b) => b.classList.toggle("active", b === tab));
        if (loginPanel) loginPanel.hidden = mode !== "login";
        registerForm.hidden = mode !== "register";
        const lErr = document.getElementById("loginError");
        const lInfo = document.getElementById("loginInfo");
        const rErr = document.getElementById("registerError");
        if (lErr) lErr.hidden = true;
        if (lInfo) lInfo.hidden = true;
        if (rErr) rErr.hidden = true;
      });
    });

    function formatFirebaseAuthError(err) {
      const code = err?.code || "";
      const map = {
        "auth/email-already-in-use": "此 Email 已經註冊過，請直接切換到「Firebase 登入」。",
        "auth/invalid-email": "Email 格式不正確，請重新確認。",
        "auth/weak-password": "密碼強度不足，請設定至少 6 個字元。",
        "auth/invalid-credential": "Email 或密碼錯誤，請再試一次。",
        "auth/user-not-found": "找不到此 Email 帳號，請先註冊。",
        "auth/wrong-password": "密碼錯誤，請再試一次。",
        "auth/popup-closed-by-user": "您已關閉 Google 登入視窗。",
        "auth/unauthorized-domain": "此網域尚未加入 Firebase Authentication → Authorized domains（請加入 morita717.github.io）。",
        "auth/operation-not-allowed": "請先至 Firebase Console → Authentication → Sign-in method 開啟此登入方式。"
      };
      return map[code] || err?.message || "登入失敗，請稍後再試。";
    }

    // Firebase Google 登入按鈕
    const fbGoogleBtn = document.getElementById("firebaseGoogleLoginBtn");
    if (fbGoogleBtn) fbGoogleBtn.addEventListener("click", firebaseSignInWithGoogle);

    // 忘記密碼重設信
    const resetPwdBtn = document.getElementById("resetPasswordBtn");
    if (resetPwdBtn) {
      resetPwdBtn.addEventListener("click", async () => {
        const errEl = document.getElementById("loginError");
        const infoEl = document.getElementById("loginInfo");
        const email = document.getElementById("loginUsername").value.trim();
        errEl.hidden = true;
        infoEl.hidden = true;
        if (!fb.enabled || !fb.auth) {
          errEl.textContent = "Firebase 尚未連線，無法寄送重設密碼信。";
          errEl.hidden = false;
          return;
        }
        if (!email) {
          errEl.textContent = "請先在上方輸入您的 Email，再點選「忘記密碼」。";
          errEl.hidden = false;
          return;
        }
        showLoading("寄送重設信中", "正在透過 Firebase 寄送密碼重設信…", 50);
        try {
          await fb.auth.sendPasswordResetEmail(email);
          infoEl.textContent = `✔ 已寄送密碼重設信至 ${email}，請前往信箱查收（含垃圾郵件匣）。`;
          infoEl.hidden = false;
        } catch (err) {
          errEl.textContent = formatFirebaseAuthError(err);
          errEl.hidden = false;
        } finally {
          hideLoading();
        }
      });
    }

    // Firebase Email 註冊
    registerForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("registerError");
      const email = document.getElementById("regUsername").value.trim();
      const displayName = document.getElementById("regDisplayName").value.trim();
      const background = document.getElementById("regBackground").value;
      const password = document.getElementById("regPassword").value;

      if (!email || !displayName || !password) { errEl.textContent = t("errEmpty"); errEl.hidden = false; return; }
      if (!isAllowedMCUEmail(email)) {
        errEl.textContent = "僅限使用銘傳大學 @me.mcu.edu.tw 或 @mail.mcu.edu.tw 信箱註冊帳號。";
        errEl.hidden = false;
        return;
      }
      if (password.length < 6) { errEl.textContent = "密碼長度至少需要 6 個字元。"; errEl.hidden = false; return; }
      if (!fb.enabled || !fb.auth) {
        errEl.textContent = "Firebase 尚未初始化完成，請確認 firebase-config.js 與網路連線。";
        errEl.hidden = false;
        return;
      }

      showLoading("建立 Firebase 帳號中", "正在註冊使用者並同步至雲端資料庫…", 45);
      try {
        const cred = await fb.auth.createUserWithEmailAndPassword(email, password);
        await cred.user.updateProfile({ displayName });
        await syncUserProfileToFirestore(cred.user.uid, {
          uid: cred.user.uid,
          username: email,
          displayName,
          authType: "Firebase Email",
          background
        });
        const users = loadUsers();
        const key = email.toLowerCase();
        users[key] = { uid: cred.user.uid, username: email, displayName, authType: "Firebase Email", background, createdAt: new Date().toISOString(), history: [] };
        saveUsers(users);
        state.currentUser = key;
        localStorage.setItem(STORAGE_KEYS.SESSION, key);
        if (ADMIN_EMAILS.includes(key)) {
          sessionStorage.setItem("jp_cefr_admin_autounlock", "1");
          localStorage.setItem("jp_cefr_admin_session", "1");
        }
        errEl.hidden = true;
        registerForm.reset();
        resetQuizPanelsToIntro();
        renderAuthOrDashboard();
      } catch (err) {
        errEl.textContent = formatFirebaseAuthError(err);
        errEl.hidden = false;
      } finally {
        hideLoading();
      }
    });

    // Firebase Email 登入（亦支援 admin 管理員帳號自動進入教師控制介面）
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("loginError");
      const infoEl = document.getElementById("loginInfo");
      const email = document.getElementById("loginUsername").value.trim();
      const password = document.getElementById("loginPassword").value;
      if (infoEl) infoEl.hidden = true;

      if (!email || !password) { errEl.textContent = t("errEmpty"); errEl.hidden = false; return; }

      // 1. 檢查是否為管理員帳號 (admin 或 admin@me.mcu.edu.tw)
      const lowerId = email.toLowerCase();
      if (lowerId === "admin" || lowerId === "admin@me.mcu.edu.tw") {
        showLoading("驗證管理員身分中", "正在核對權限並準備開啟教師控制介面…", 45);
        try {
          let cloudPinHash = "";
          if (fb.enabled && fb.db) {
            try {
              const doc = await fb.db.collection("settings").doc("global").get();
              if (doc.exists) cloudPinHash = doc.data()?.teacherPinHash || "";
            } catch { /* ignore */ }
          }
          const localSettings = loadSettings();
          const validPin =
            password === ADMIN_DEFAULT_PASS ||
            password === (localSettings.teacherPin || "teacher2026") ||
            (localSettings.teacherPinHash && hashAdminPin(password) === localSettings.teacherPinHash) ||
            (cloudPinHash && hashAdminPin(password) === cloudPinHash);

          if (!validPin) {
            errEl.textContent = "管理員密碼錯誤（預設密碼：admin2026 或教師後台密碼）。";
            errEl.hidden = false;
            return;
          }

          const users = loadUsers();
          if (!users[ADMIN_KEY]) {
            users[ADMIN_KEY] = {
              username: ADMIN_KEY,
              displayName: "系統管理員 (Admin)",
              authType: "管理員帳號",
              background: "over5",
              createdAt: new Date().toISOString(),
              history: [],
              creativeHistory: []
            };
            saveUsers(users);
          }
          state.currentUser = ADMIN_KEY;
          localStorage.setItem(STORAGE_KEYS.SESSION, ADMIN_KEY);
          sessionStorage.setItem("jp_cefr_admin_autounlock", "1");
          localStorage.setItem("jp_cefr_admin_session", "1");
          errEl.hidden = true;
          updateLoading("管理員驗證通過，正在自動進入控制介面…", 100);
          await sleep(220);
          window.location.href = "teacher.html";
          return;
        } finally {
          hideLoading();
        }
      }

      // 2. 檢查是否為指定測試訪客帳號 (guest@mcu.edu.tw / guest001，嚴格鎖定本地體驗，絕不消耗後端 AI Token)
      if (lowerId === GUEST_KEY) {
        if (password !== GUEST_PASS) {
          errEl.textContent = "帳號或密碼錯誤，請再確認。";
          errEl.hidden = false;
          return;
        }
        errEl.hidden = true;
        loginForm.reset();
        loginAsGuest();
        return;
      }

      if (!fb.enabled || !fb.auth) {
        errEl.textContent = "Firebase 尚未初始化完成，請確認 firebase-config.js 與網路連線。";
        errEl.hidden = false;
        return;
      }
      if (!isAllowedMCUEmail(email)) {
        errEl.textContent = "僅限使用銘傳大學 @me.mcu.edu.tw 或 @mail.mcu.edu.tw 信箱登入。";
        errEl.hidden = false;
        return;
      }

      showLoading("登入 Firebase 中", "正在驗證帳號並同步雲端測驗紀錄…", 45);
      try {
        await fb.auth.signInWithEmailAndPassword(email, password);
        errEl.hidden = true;
        loginForm.reset();
        resetQuizPanelsToIntro();
        renderAuthOrDashboard();
      } catch (err) {
        errEl.textContent = formatFirebaseAuthError(err);
        errEl.hidden = false;
      } finally {
        hideLoading();
      }
    });

    // 訪客體驗登入（透過 guest@mcu.edu.tw / guest001 驗證；可呼叫後端受限流保護的 AI，紀錄僅存本機不寫入正式班級雲端）
    function loginAsGuest(scrollTargetId = "") {
      const users = loadUsers();
      if (!users[GUEST_KEY]) {
        users[GUEST_KEY] = {
          username: GUEST_KEY,
          displayName: "訪客測試帳號 (Guest)",
          authType: "訪客測試模式（AI 限流保護）",
          background: "1to3",
          createdAt: new Date().toISOString(),
          history: [],
          creativeHistory: []
        };
        saveUsers(users);
      }
      state.currentUser = GUEST_KEY;
      localStorage.setItem(STORAGE_KEYS.SESSION, GUEST_KEY);
      resetQuizPanelsToIntro();
      renderAuthOrDashboard();
      if (scrollTargetId) {
        document.getElementById(scrollTargetId)?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }

    // 登出 & CSV
    document.getElementById("logoutBtn").addEventListener("click", async () => {
      if (fb.enabled && fb.auth) {
        try { await fb.auth.signOut(); } catch { /* ignore */ }
      }
      state.currentUser = null;
      fb.currentUid = null;
      localStorage.removeItem(STORAGE_KEYS.SESSION);
      sessionStorage.removeItem("jp_cefr_admin_autounlock");
      localStorage.removeItem("jp_cefr_admin_session");
      renderAuthOrDashboard();
    });
    document.getElementById("exportCsvAuthBtn").addEventListener("click", exportAllRecordsToCSV);
    document.getElementById("exportCsvDashBtn").addEventListener("click", exportAllRecordsToCSV);
    const tExpBtn = document.getElementById("teacherExportCsvBtn");
    if (tExpBtn) tExpBtn.addEventListener("click", exportAllRecordsToCSV);

    // AI 金鑰已隱藏於後端 .env，前端僅於存在設定欄位時綁定
    if (document.getElementById("aiProviderSelect")) {
      function persistAiForm() {
        const provider = document.getElementById("aiProviderSelect").value;
        const baseUrl = document.getElementById("aiBaseUrlInput").value.trim() || MERCURY_DEFAULT_BASE;
        const apiKey = document.getElementById("geminiApiKeyInput").value.trim();
        const model = document.getElementById("geminiModelSelect").value;
        localStorage.setItem("jp_cefr_ai_provider_v2", provider);
        localStorage.setItem("jp_cefr_ai_base_v2", baseUrl);
        localStorage.setItem(STORAGE_KEYS.GEMINI_KEY, apiKey);
        localStorage.setItem(STORAGE_KEYS.GEMINI_MODEL, model);
      }
      document.getElementById("aiProviderSelect").addEventListener("change", (e) => {
        syncProviderUI(e.target.value);
        persistAiForm();
      });
      document.getElementById("saveGeminiKeyBtn").addEventListener("click", () => {
        persistAiForm();
        const cfg = getGeminiConfig();
        const tag = cfg.provider === "mercury" ? "Mercury API" : "Gemini";
        updateGeminiStatusUI(cfg.apiKey ? "online" : "offline", cfg.apiKey ? `✔ 已儲存 ${tag} 設定（模型：${cfg.model}），可點擊「測試連線」。` : t("geminiStatusOffline"));
      });
      document.getElementById("testGeminiKeyBtn").addEventListener("click", () => {
        persistAiForm();
        testGeminiConnection();
      });
    }

    // 手動雙向同步個人紀錄（本地 ↔ Firebase）
    const syncMyBtn = document.getElementById("syncMyHistoryBtn");
    if (syncMyBtn) syncMyBtn.addEventListener("click", syncCurrentUserHistoryBidirectional);

    // 清除個人紀錄
    document.getElementById("clearMyHistoryBtn").addEventListener("click", () => {
      if (!state.currentUser || !confirm(t("confirmClear"))) return;
      const users = loadUsers();
      if (users[state.currentUser]) { users[state.currentUser].history = []; saveUsers(users); renderAuthOrDashboard(); }
    });

    // 測驗控制
    document.getElementById("startQuizBtn").addEventListener("click", startQuiz);
    document.getElementById("retakeQuizBtn").addEventListener("click", startQuiz);
    document.getElementById("printReportBtn").addEventListener("click", () => window.print());
    document.getElementById("toggleReviewBtn").addEventListener("click", () => {
      const box = document.getElementById("answerReviewBox");
      box.hidden = !box.hidden;
    });
    document.getElementById("quizPrevBtn").addEventListener("click", () => { if (state.quiz.index > 0) { state.quiz.index--; renderCurrentQuestion(); } });
    document.getElementById("quizNextBtn").addEventListener("click", () => { if (state.quiz.index < state.quiz.questions.length - 1) { state.quiz.index++; renderCurrentQuestion(); } });
    document.getElementById("quizSubmitBtn").addEventListener("click", () => {
      state.quiz.writtenEval = evaluateWrittenWeighted(state.quiz.questions, state.quiz.answers);
      if (state.quiz.includeSpeaking) {
        document.getElementById("quizActiveBox").hidden = true;
        document.getElementById("speakingActiveBox").hidden = false;
        document.getElementById("speakingTranscript").value = "";
        document.getElementById("speakingAudioPreview").hidden = true;
        document.getElementById("speakingEvalStatus").hidden = true;
      } else {
        finalizeAndSaveResult(null);
      }
    });

    // 口說控制（嚴格語音轉文字，禁止手動鍵入或貼上）
    document.getElementById("speakingTaskSelect").addEventListener("change", renderSelectedSpeakingTask);
    document.getElementById("startRecordBtn").addEventListener("click", startSpeakingRecording);
    document.getElementById("stopRecordBtn").addEventListener("click", stopSpeakingRecording);
    const clearSpeakBtn = document.getElementById("clearSpeakingTranscriptBtn");
    if (clearSpeakBtn) {
      clearSpeakBtn.addEventListener("click", () => {
        if (state.speaking.isRecording) stopSpeakingRecording();
        document.getElementById("speakingTranscript").value = "";
        document.getElementById("speakingAudioPreview").hidden = true;
        document.getElementById("recordingTimer").textContent = "00:00";
        document.getElementById("speechSupportNote").textContent = "已清除錄音與轉寫內容，請重新點擊「開始錄音並即時轉寫日語」。";
      });
    }
    const speakingTextarea = document.getElementById("speakingTranscript");
    if (speakingTextarea) {
      speakingTextarea.readOnly = true;
      ["paste", "drop", "cut", "beforeinput"].forEach((evt) => {
        speakingTextarea.addEventListener(evt, (e) => e.preventDefault());
      });
      speakingTextarea.addEventListener("keydown", (e) => {
        const allowed = ["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"];
        if (!allowed.includes(e.key)) e.preventDefault();
      });
    }
    document.getElementById("skipSpeakingBtn").addEventListener("click", () => finalizeAndSaveResult(null));
    document.getElementById("evaluateSpeakingBtn").addEventListener("click", async () => {
      const transcript = document.getElementById("speakingTranscript").value.trim();
      if (!transcript) {
        alert("請先點擊「開始錄音並即時轉寫日語」以語音作答（本欄位禁止手動編輯；若暫時不測口說，可點擊「略過口說」）。");
        return;
      }
      if (state.speaking.isRecording) stopSpeakingRecording();
      const statusEl = document.getElementById("speakingEvalStatus");
      const evalBtn = document.getElementById("evaluateSpeakingBtn");
      const aiLabel = isCurrentUserAllowedForAI()
        ? (state.lang === "ja" ? "AI 口頭 Can-Do 採点エンジン" : "AI 口說 Can-Do 評分引擎")
        : (state.lang === "ja" ? "ローカル Can-Do 評価器" : "本地 Can-Do 評估器");
      statusEl.hidden = false;
      statusEl.textContent = `正在呼叫 ${aiLabel} 依 Can-Do 量表評分日語口說…`;
      evalBtn.disabled = true;
      showLoading(
        state.lang === "ja" ? "スピーキング Can-Do 採点中…" : "正在評分日語口說 Can-Do…",
        `正在將轉寫內容送交 ${aiLabel} 進行四維度分析…`,
        38
      );
      try {
        const task = SPEAKING_TASKS.find((x) => x.id === document.getElementById("speakingTaskSelect").value) || SPEAKING_TASKS[1];
        const spResult = await evaluateSpeakingWithGeminiOrLocal(transcript, task);
        updateLoading("正在合併筆試與口說權重，產出正式報告…", 88);
        await sleep(240);
        updateLoading("完成！", 100);
        await sleep(180);
        finalizeAndSaveResult(spResult);
        document.getElementById("quizResultBox").scrollIntoView({ behavior: "smooth", block: "start" });
      } finally {
        hideLoading();
        evalBtn.disabled = false;
        statusEl.hidden = true;
      }
    });

    // 教師後台已分離至獨立頁面 teacher.html，僅於存在對應元素時綁定
    if (document.getElementById("teacherLoginForm")) {
      document.getElementById("teacherLoginForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const pin = document.getElementById("teacherPinInput").value;
        const errEl = document.getElementById("teacherLoginError");
        if (pin !== loadSettings().teacherPin) {
          errEl.textContent = "密碼錯誤，請再試一次（預設：teacher2026）。";
          errEl.hidden = false;
          return;
        }
        errEl.hidden = true;
        state.teacherUnlocked = true;
        document.getElementById("teacherLockBox").hidden = true;
        document.getElementById("teacherDashboardBox").hidden = false;
        document.getElementById("teacherPinInput").value = "";
        if (fb.enabled && fb.currentUid) {
          showLoading("同步雲端資料庫中", "正在從 Firebase Firestore 載入班級紀錄…", 50);
          try { await syncAllCloudRecordsToTeacher(); } finally { hideLoading(); }
        }
        renderTeacherDashboard();
      });

      document.getElementById("teacherLockBtn").addEventListener("click", () => {
        state.teacherUnlocked = false;
        document.getElementById("teacherLockBox").hidden = false;
        document.getElementById("teacherDashboardBox").hidden = true;
      });

      document.querySelectorAll(".teacher-tab").forEach((tab) => {
        tab.addEventListener("click", () => {
          const mode = tab.dataset.teacherTab;
          document.querySelectorAll(".teacher-tab").forEach((b) => b.classList.toggle("active", b === tab));
          document.getElementById("teacherOverviewPanel").hidden = mode !== "overview";
          document.getElementById("teacherSettingsPanel").hidden = mode !== "settings";
        });
      });

      document.getElementById("teacherSearchInput").addEventListener("input", renderTeacherDashboard);
      document.getElementById("teacherLevelFilter").addEventListener("change", renderTeacherDashboard);
      document.getElementById("closeTeacherDetailBtn").addEventListener("click", () => {
        document.getElementById("teacherDetailDrawer").hidden = true;
      });

      document.getElementById("teacherSettingsForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const s = loadSettings();
        s.googleClientId = document.getElementById("setGoogleClientId").value.trim();
        s.allowedDomains = document.getElementById("setAllowedDomain").value.trim();
        s.writtenWeight = Number(document.getElementById("setWrittenWeight").value) || 0.6;
        const newPin = document.getElementById("setNewPin").value.trim();
        if (newPin) s.teacherPin = newPin;
        const fbRaw = (document.getElementById("setFirebaseConfigJson")?.value || "").trim();
        if (fbRaw) {
          try {
            const parsed = JSON.parse(fbRaw);
            if (!parsed.apiKey || !parsed.projectId) throw new Error("缺少 apiKey 或 projectId");
            localStorage.setItem("jp_cefr_firebase_cfg_v2", JSON.stringify(parsed));
            initFirebase();
          } catch (err) {
            alert(`Firebase Config JSON 格式有誤：${err.message}`);
            return;
          }
        }
        saveSettings(s);
        document.getElementById("setNewPin").value = "";
        const savedMsg = document.getElementById("teacherSettingsSavedMsg");
        savedMsg.hidden = false;
        setTimeout(() => { savedMsg.hidden = true; }, 2500);
        initGoogleSignInButton();
      });
    }
  }

  function init() {
    const savedKey = localStorage.getItem(STORAGE_KEYS.SESSION);
    if (savedKey && loadUsers()[savedKey]) state.currentUser = savedKey;

    if (document.getElementById("aiProviderSelect")) {
      const cfg = getGeminiConfig();
      document.getElementById("aiProviderSelect").value = cfg.provider;
      document.getElementById("aiBaseUrlInput").value = cfg.baseUrl;
      syncProviderUI(cfg.provider, cfg.model);
      document.getElementById("geminiApiKeyInput").value = cfg.apiKey;
      if (cfg.apiKey) updateGeminiStatusUI("online", `已載入 ${cfg.provider === "mercury" ? "Mercury" : "Gemini"} API Key（模型：${cfg.model}），可點擊「測試連線」確認。`);
    }

    bindCreativeStudioEvents();
    bindEvents();
    applyLanguage(state.lang);
    initFirebase();
    initGoogleSignInButton();
    checkBackendHealth();
  }

  /* ------------------------------------------------------------------------
     12. 日語小遊戲（短歌・俳句）＆ 段階式日語／商業書信寫作演習
     ------------------------------------------------------------------------ */
  const STUDIO_DIFF_LABELS = {
    1: "Lv.1 入門・日常短文（A1–A2）",
    2: "Lv.2 初中級・生活與校園書信（A2–B1）",
    3: "Lv.3 中級・意見與論理短文（B1–B2）",
    4: "Lv.4 中高級・商務基礎メール（B2）",
    5: "Lv.5 高級・正式商業書信／致歉與交涉（C1–C2）"
  };

  const studioState = {
    mode: "writing", // writing | tanka | haiku
    difficulty: 1,
    currentPrompt: null,
    recentTopics: []
  };

  function getStudioModeLabel(mode) {
    if (mode === "tanka") return "短歌創作 (5-7-5-7-7)";
    if (mode === "haiku") return "俳句創作 (5-7-5)";
    return "段階式日語寫作";
  }

  function updateStudioHeaderUI() {
    const mode = studioState.mode;
    const diffBar = document.getElementById("writingDifficultyBar");
    const badge = document.getElementById("studioModeBadge");
    const headline = document.getElementById("studioHeadline");
    const subhint = document.getElementById("studioSubhint");
    const genBtn = document.getElementById("generateCreativePromptBtn");
    if (!badge) return;

    if (diffBar) diffBar.hidden = mode !== "writing";
    if (mode === "writing") {
      badge.textContent = STUDIO_DIFF_LABELS[studioState.difficulty];
      headline.textContent = "先閱讀 AI 標準範例，再挑戰 AI 改編新情境寫作";
      subhint.textContent = "每次點擊都會即時生成全新的日語範例與改編題目，由入門短文逐步進階到正式商業書信。";
      genBtn.textContent = "AI 生成範例與改編新題目";
    } else if (mode === "tanka") {
      badge.textContent = "短歌創作小遊戲 · 5・7・5・7・7（31音）";
      headline.textContent = "挑戰現代短歌創作：由 AI 隨機出題並評析音律與餘韻";
      subhint.textContent = "每次點擊皆產生全新季節意象與情景引導，寫完後自動評分並上傳雲端。";
      genBtn.textContent = "AI 生成全新短歌題目";
    } else {
      badge.textContent = "俳句與季語小遊戲 · 5・7・5（17音）";
      headline.textContent = "挑戰日語俳句創作：由 AI 指定季語並評析 5-7-5 意境";
      subhint.textContent = "每次點擊皆切換不同季節與季語，體驗日語最精煉的十七音表現力。";
      genBtn.textContent = "AI 生成全新俳句題目";
    }
  }

  function updateCreativeCharCount() {
    const input = document.getElementById("creativeInput");
    const counter = document.getElementById("creativeCharCount");
    if (!input || !counter) return;
    const raw = input.value.replace(/\s+/g, "");
    if (studioState.mode === "tanka") {
      counter.textContent = `目前 ${raw.length} 字（短歌目安：5・7・5・7・7 共 31 音）`;
    } else if (studioState.mode === "haiku") {
      counter.textContent = `目前 ${raw.length} 字（俳句目安：5・7・5 共 17 音）`;
    } else {
      const rec = studioState.currentPrompt?.recommendedChars || "80〜260字";
      counter.textContent = `目前 ${raw.length} 字（建議字數：${rec}）`;
    }
  }

  function updateWritingDifficultyBadges(creativeHistory) {
    const doneDiffs = new Set(
      (creativeHistory || []).filter((x) => x.mode === "writing").map((x) => Number(x.difficulty))
    );
    document.querySelectorAll(".diff-step").forEach((btn) => {
      const d = Number(btn.dataset.diff);
      const lvEl = btn.querySelector(".diff-lv");
      if (lvEl) lvEl.textContent = doneDiffs.has(d) ? `Lv.${d} ✔` : `Lv.${d}`;
      btn.classList.toggle("completed", doneDiffs.has(d));
    });
  }

  // 訪客／離線體驗用內建多題庫（每次輪替不同題目，無須登入即可完整體驗短歌、俳句與 Lv.1–Lv.5 範例改編寫作）
  const GUEST_CREATIVE_POOL = {
    tanka: [
      {
        titleJa: "冬の夕暮れと白い息", titleZh: "冬日黃昏與白色吐息",
        themeJa: "寒い夕方、帰り道でふと吐いた息が白く消えていく瞬間を詠んでみましょう。",
        themeZh: "描寫寒冬傍晚走在回家路上，看見白色呼氣緩緩消散於空氣中的心情。",
        seasonWord: "白い息・冬の夕暮れ",
        sampleTanka: "白い息 そっと溶けゆく 夕暮れに 言い出せぬまま 駅へ急ぎぬ",
        sampleNoteZh: "5(しろいいき)・7(そっととけゆく)・5(ゆうぐれに)・7(いいだせぬまま)・7(えきへいそぎぬ)，以白氣對比說不出口的話。",
        tipsZh: ["以 5・7・5・7・7（共 31 拍）為目標，句與句之間可用空白區隔。", "加入一個具體畫面（如圍巾、路燈、站牌）能讓情緒更立體。"]
      },
      {
        titleJa: "放課後の図書館と雨音", titleZh: "放學後的圖書館與雨聲",
        themeJa: "静かな図書館の窓辺で、外の雨音を聞きながらページをめくる時間を詠みましょう。",
        themeZh: "捕捉在安靜圖書館窗邊聽著雨聲、獨自翻閱書頁時的微光與思緒。",
        seasonWord: "雨音・窓辺の灯り",
        sampleTanka: "雨音を 遠く聴きつつ ページ繰る まだ見ぬ季節 そっと探して",
        sampleNoteZh: "5(あまおとを)・7(とおくききつつ)・5(ぺーじくる)・7(まだみぬきせつ)・7(そっとさがして)，動靜對比柔和。",
        tipsZh: ["試著用聽覺（雨音）或觸覺（紙頁微涼）開場。", "下句（7・7）收束在內心的感受或餘韻。"]
      },
      {
        titleJa: "ホームの風と帰り道", titleZh: "月台上的晚風與歸途",
        themeJa: "電車を待つホームで吹く風と、過ぎ去った一日を思い返すひとときを詠みましょう。",
        themeZh: "描寫在車站月台等車時吹過的晚風，回望這一天留下的小小回憶。",
        seasonWord: "夜風・終電の灯",
        sampleTanka: "冷たき風 ホームを過ぎて 君の影 思い出ばかり 胸に残りぬ",
        sampleNoteZh: "運用「ホーム」「君の影」營造日系視覺小說般的日常惆悵感。",
        tipsZh: ["可用現代日語直接創作，不必強求古典文法。", "結尾留一點空白（餘韻），不必把情緒說滿。"]
      }
    ],
    haiku: [
      {
        titleJa: "初雪の朝", titleZh: "初雪之晨",
        kigo: "初雪〔はつゆき・冬〕", kigoMeaningZh: "今年冬天落下的第一場雪，象徵清新與靜謐的冬季開端。",
        sceneJa: "朝カーテンを開けたら、窓の外にうっすらと初雪が積もっていました。",
        themeZh: "請將「初雪」融入 5・7・5 十七音之中，描寫清晨推開窗簾看見雪景的那一瞬間。",
        sampleHaiku: "初雪や 静かな窓に 息白し",
        sampleNoteZh: "5(はつゆきや)・7(しずかなまどに)・5(いきしろし)，運用切字「や」凝縮視覺與寒意。",
        tipsZh: ["善用切字「や」「かな」「けり」幫助聚焦畫面。", "17 音篇幅短小，只抓一個最鮮明的瞬間即可。"]
      },
      {
        titleJa: "夏夜の風鈴", titleZh: "夏夜風鈴",
        kigo: "風鈴〔ふうりん・夏〕", kigoMeaningZh: "夏季聽覺代表季語，清脆鈴聲帶來陣陣涼意。",
        sceneJa: "蒸し暑い夜、ベランダの風鈴がかすかな風に揺れてチリンと鳴りました。",
        themeZh: "請融入季語「風鈴」，描繪悶熱夏夜裡微風吹過、鈴聲響起的清爽瞬間。",
        sampleHaiku: "風鈴の ひと声揺れて 夜風かな",
        sampleNoteZh: "5(ふうりんの)・7(ひとこえゆれて)・5(よかぜかな)，以聲響帶出涼風。",
        tipsZh: ["避免放入兩個不同季節的季語（忌季重なり）。", "試著用顏色或聲音取代抽象形容詞「涼しい」。"]
      },
      {
        titleJa: "金木犀の帰り道", titleZh: "桂花飄香的歸途",
        kigo: "金木犀〔きんもくせい・秋〕", kigoMeaningZh: "深秋綻放的橘色小花，以濃郁甜香喚起季節記憶。",
        sceneJa: "夕暮れの坂道で、どこからともなく金木犀の甘い香りが漂ってきました。",
        themeZh: "請以「金木犀」為季語，描寫黃昏步行時忽聞花香的秋日情懷。",
        sampleHaiku: "夕暮れや 金木犀の 香をたどる",
        sampleNoteZh: "5(ゆうぐれや)・7(きんもくせいの)・5(かをたどる)，簡潔優雅。",
        tipsZh: ["「金木犀」本身有 6 拍（きんもくせい），通常放在中七搭配「の／や」。"]
      }
    ],
    writing: {
      1: [
        {
          levelLabel: "Lv.1 入門・日常短文（A1–A2）", cefrRange: "A1–A2", recommendedChars: "80〜120字",
          titleJa: "私の週末の過ごし方", titleZh: "我的週末生活",
          exampleScenarioJa: "日本語のクラスで「週末の過ごし方」について短い自己紹介文を書く場面。",
          exampleScenarioZh: "在日語課上撰寫一篇介紹「週末都在做什麼」的簡短丁寧體短文。",
          modelExampleJa: "私は週末によく図書館へ行きます。静かな場所で日本語を勉強するのが好きだからです。昼ごはんのあとで、友達と近くのカフェでコーヒーを飲みながら、いろいろな話をします。とても楽しい時間です。",
          keyExpressions: [
            { expr: "〜のが好きだからです", noteZh: "說明自己喜歡做某件事的理由（普通形＋の＋が好き）。" },
            { expr: "〜のあとで", noteZh: "表達動作先後順序「在……之後」。" },
            { expr: "〜ながら", noteZh: "表示同時進行兩個動作「一邊……一邊……」。" }
          ],
          arrangedScenarioJa: "【アレンジ課題】あなたは「平日の放課後（または仕事の後）の過ごし方」について、日本語で80〜120字程度の短い紹介文を書いてください。好きな場所・一緒に過ごす人（または一人の楽しみ）・感想を必ず入れてください。",
          arrangedScenarioZh: "【AI 改編新題】請改寫為介紹「平日放學後（或下班後）的度過方式」，必須包含：常去的地點、做什麼活動、以及簡短感想。",
          requirementsZh: ["統一使用です・ます體（基本丁寧體）。", "至少運用 1 個理由表現（〜からです／〜ので）或順序表現。", "建議字數 80〜120 字。"]
        }
      ],
      2: [
        {
          levelLabel: "Lv.2 初中級・生活與校園書信（A2–B1）", cefrRange: "A2–B1", recommendedChars: "120〜180字",
          titleJa: "先生への欠席連絡メール", titleZh: "寫給老師的請假信",
          exampleScenarioJa: "体調不良のため、明日のゼミを欠席することを指導教員に伝えるメール。",
          exampleScenarioZh: "因身體不適，向指導教授請假明天研討課的禮貌電郵範例。",
          modelExampleJa: "件名：明日のゼミ欠席のご連絡（氏名）\n\n佐藤先生\n\nお世話になっております。3年の林です。\n昨日の夜から熱があり、明日のゼミを欠席させていただきたいと存じます。ご迷惑をおかけして大変申し訳ございません。\nなお、今週の課題は本日中にメールで提出いたします。\nよろしくお願いいたします。",
          keyExpressions: [
            { expr: "〜させていただきたいと存じます", noteZh: "委婉向師長請求許可「希望能容許我……」。" },
            { expr: "ご迷惑をおかけして申し訳ございません", noteZh: "標準校園／職場致歉用語。" },
            { expr: "なお、〜いたします", noteZh: "補充後續配套處理（如補交作業），展現負責任態度。" }
          ],
          arrangedScenarioJa: "【アレンジ課題】あなたは家族の用事（または就職面接）のため、来週水曜日の日本語授業に30分ほど遅刻する予定です。担当の山田先生へ、遅刻の連絡とお詫び、および配布資料の確認をお願いするメールを120〜180字程度で書いてください。",
          arrangedScenarioZh: "【AI 改編新題】因家庭事務或面試，下週三日語課預計遲到約 30 分鐘。請寫一封禮貌電郵給山田老師說明遲到原因、致歉並詢問講義領取方式。",
          requirementsZh: ["包含件名、稱呼、自我報上姓名、遲到原因與致歉。", "加上後續補救或詢問講義的句子。", "建議字數 120〜180 字。"]
        }
      ],
      3: [
        {
          levelLabel: "Lv.3 中級・意見與論理短文（B1–B2）", cefrRange: "B1–B2", recommendedChars: "180〜260字",
          titleJa: "語学学習とAIツールの活用", titleZh: "語言學習與 AI 工具的運用",
          exampleScenarioJa: "外国語学習にAI翻訳やチャットツールを使うことについて自分の意見を述べる短文。",
          exampleScenarioZh: "針對外語學習中是否應該活用 AI 工具，表達立場、理由與平衡觀點的論理短文。",
          modelExampleJa: "近年、外国語学習にAIツールを活用する学生が増えている。私は、使い方を工夫すればAIは非常に有効な学習補助になると考える。なぜなら、時間や場所を問わず会話や作文の練習ができ、即座に誤りを修正してもらえるからである。一方で、AIに頼りすぎると自分で考える力が弱まる恐れもある。したがって、基礎文法を自ら学んだ上で、実践の相手としてAIを取り入れるのが望ましい。",
          keyExpressions: [
            { expr: "私は〜と考える。なぜなら〜からである。", noteZh: "清晰呈現「主張 → 理由」的論說文骨架。" },
            { expr: "一方で、〜恐れもある。", noteZh: "提出反面顧慮，使論點更客觀有說服力。" },
            { expr: "したがって、〜のが望ましい。", noteZh: "用「したがって」引出結論與建議。" }
          ],
          arrangedScenarioJa: "【アレンジ課題】「大学の授業は対面授業とオンライン授業のどちらが望ましいか」というテーマについて、あなたの立場・理由・反面（注意点）・結論の構成で180〜260字程度の意見文を書いてください。",
          arrangedScenarioZh: "【AI 改編新題】請以「大學課程採實體授課或線上授課何者較佳」為題，依照「立場 → 理由 → 反面考量 → 結論」四段式架構撰寫意見短文。",
          requirementsZh: ["文體必須前後統一（全部用だ・である體，或全部用です・ます體）。", "至少使用 2 個論理接續表現（なぜなら／一方で／したがって 等）。", "建議字數 180〜260 字。"]
        }
      ],
      4: [
        {
          levelLabel: "Lv.4 中高級・商務基礎メール（B2）", cefrRange: "B2", recommendedChars: "180〜260字",
          titleJa: "取引先へのオンライン打ち合わせ依頼", titleZh: "向合作企業預約線上會議",
          exampleScenarioJa: "取引先の担当者へ、新企画についてオンライン打ち合わせの日程調整をお願いするメール。",
          exampleScenarioZh: "寄給外部合作廠商窗口，邀請安排線上會議並提出三個候補時段的基礎商務電郵。",
          modelExampleJa: "件名：新企画に関するお打ち合わせ日程のご相談\n\n株式会社明光商事\n企画部 鈴木様\n\nいつも大変お世話になっております。銘伝株式会社の陳でございます。\n先日は資料をお送りいただき、誠にありがとうございました。\nつきましては、今後の進め方について30分ほどオンラインでお打ち合わせのお時間を頂戴できますでしょうか。\n恐れ入りますが、下記候補日よりご都合のよろしい日時をお知らせいただけますと幸いです。\n・1月15日（木）14:00〜16:00\n・1月16日（金）10:00〜12:00\nお忙しいところ恐縮ですが、何卒よろしくお願い申し上げます。",
          keyExpressions: [
            { expr: "いつも大変お世話になっております。", noteZh: "日本社外商務郵件最標準的開場寒暄。" },
            { expr: "恐れ入りますが、〜いただけますと幸いです。", noteZh: "緩衝語（クッション言葉）＋委婉請求，降低壓迫感。" },
            { expr: "お忙しいところ恐縮ですが、何卒よろしくお願い申し上げます。", noteZh: "對對方撥冗的配慮與正式結尾。" }
          ],
          arrangedScenarioJa: "【アレンジ課題】あなたは銘伝株式会社の営業担当です。昨日オンライン商談を行った「株式会社青葉デザイン・高橋様」宛てに、お時間いただいたお礼と、商談で話題になったサービス紹介資料の送付案内、および来週のフォロー確認を伝えるビジネスメールを書いてください。",
          arrangedScenarioZh: "【AI 改編新題】請扮演銘傳股份有限公司業務，寄一封商務感謝暨資料送付郵件給昨日線上洽談的「青葉設計・高橋先生」，表達感謝、說明附件資料內容，並禮貌告知下週追蹤。",
          requirementsZh: ["須具備完整社外郵件格式（件名、公司與職稱敬稱、開場問候、正文、結尾）。", "正確區分尊敬語與謙讓語（例：お送りいたします／ご覧いただけますと幸いです）。", "建議字數 180〜260 字。"]
        }
      ],
      5: [
        {
          levelLabel: "Lv.5 高級・正式商業書信／致歉與交涉（C1–C2）", cefrRange: "C1–C2", recommendedChars: "220〜320字",
          titleJa: "納品遅延に対する正式なお詫びと対策報告", titleZh: "針對交貨延遲之正式商業致歉與對策書信",
          exampleScenarioJa: "自社側の手配ミスにより納品が2日遅れることになった際、取引先へ送る正式なお詫びメール。",
          exampleScenarioZh: "因我方作業疏失導致交期延後兩日，向重要客戶發送的正式致歉、新交期確認與再發防止對策書信。",
          modelExampleJa: "件名：【お詫び】ご注文商品の納品遅延につきまして\n\n株式会社北辰堂\n購買部 部長 田中様\n\n拝啓　時下ますますご清栄のこととお慶び申し上げます。平素は格別のご高配を賜り、厚く御礼申し上げます。\nさて、1月10日納品予定でご注文賜りましたカタログ印刷物につきまして、弊社製造工程の確認不備により、納品が2日遅れる見込みとなりました。貴社の業務に多大なご迷惑をおかけいたしますこと、深くお詫び申し上げます。\n現在、最優先で手配を進めており、1月12日（月）午前中必着にて確実にお届けいたします。今後は検品体制の二重チェックを徹底し、再発防止に万全を期す所存でございます。\n略儀ながらメールにてお詫びとご報告を申し上げます。　敬具",
          keyExpressions: [
            { expr: "平素は格別のご高配を賜り、厚く御礼申し上げます。", noteZh: "C1–C2 級正式商業書簡致謝開頭。" },
            { expr: "多大なご迷惑をおかけいたしますこと、深くお詫び申し上げます。", noteZh: "正式且具誠意的深層致歉表現。" },
            { expr: "再発防止に万全を期す所存でございます。", noteZh: "「万全を期す＋所存でございます」展現企業擔當與決心。" }
          ],
          arrangedScenarioJa: "【アレンジ課題】あなたは銘伝株式会社のプロジェクト責任者です。取引先「株式会社白雪出版・編集部 編集長 渡辺様」から依頼された翻訳原稿につきまして、専門用語の最終校閲に想定以上の時間を要しており、締切を3日間延長していただきたい状況です。誠意あるお詫び、理由の簡潔な説明、新たな確実提出日、および品質保証への配慮を含めた正式な交渉・お詫び書簡を220〜320字で作成してください。",
          arrangedScenarioZh: "【AI 改編新題】請扮演專案負責人，向「白雪出版・總編輯 渡邊先生」撰寫正式商業交涉暨致歉書信：因專業術語最終校對耗時超出預期，懇請將翻譯稿件交期延後 3 天，須包含誠懇致歉、新交期承諾與品質保證說明。",
          requirementsZh: ["使用高度正式商務敬語與書簡禮儀（含適切頭語結語或嚴謹社外書信格式）。", "清楚交代「致歉 → 簡明原因 → 新交期承諾 → 品質保證／配慮」。", "建議字數 220〜320 字。"]
        }
      ]
    }
  };

  let guestPromptCursor = 0;

  function pickGuestCreativePrompt(mode, difficulty) {
    guestPromptCursor += 1;
    if (mode === "tanka" || mode === "haiku") {
      const list = GUEST_CREATIVE_POOL[mode];
      return { ...list[guestPromptCursor % list.length], mode, difficulty: 0, source: "訪客體驗題庫" };
    }
    const list = GUEST_CREATIVE_POOL.writing[difficulty] || GUEST_CREATIVE_POOL.writing[1];
    return { ...list[guestPromptCursor % list.length], mode: "writing", difficulty, source: "訪客體驗題庫" };
  }

  function evaluateGuestCreativeLocally(p, submission) {
    const clean = submission.replace(/\s+/g, "");
    const len = clean.length;
    const politeHits = (submission.match(/です|ます|ました|ません|ございます|いたします|存じます|申し上げます|恐れ入りますが|お世話になっております/g) || []).length;
    const keigoHits = (submission.match(/ございます|いたします|存じます|申し上げます|賜り|頂戴|恐れ入りますが|何卒|恐縮/g) || []).length;
    const connectorHits = (submission.match(/ため|ので|から|しかし|一方で|したがって|なお|つきましては|さて|なぜなら/g) || []).length;

    let dims = [];
    let total = 70;
    let level = "B1";
    let strengths = "";
    let improvements = "";
    let feedbackJa = "";
    let corrected = submission;

    if (p.mode === "tanka" || p.mode === "haiku") {
      const target = p.mode === "tanka" ? 31 : 17;
      const diff = Math.abs(len - target);
      const rhythmScore = diff <= 3 ? 5 : diff <= 6 ? 4 : diff <= 10 ? 3 : 2;
      const hasKigo = p.kigo ? clean.includes(String(p.kigo).split("〔")[0].trim()) : true;
      const kigoScore = hasKigo ? 5 : 3;
      const imgScore = len >= (p.mode === "tanka" ? 20 : 10) ? 4 : 3;
      const natScore = /[\u3040-\u309f]/.test(clean) ? 4 : 2;
      total = Math.min(96, Math.max(48, Math.round(((rhythmScore + kigoScore + imgScore + natScore) / 20) * 100)));
      level = total >= 85 ? "B2" : total >= 72 ? "B1" : "A2";
      dims = [
        { nameZh: p.mode === "tanka" ? "音數與律動 (5-7-5-7-7)" : "音數與律動 (5-7-5)", score: rhythmScore, commentZh: `目前約 ${len} 字（參考音數 ${target} 音）。` },
        { nameZh: p.mode === "tanka" ? "意象與餘韻" : "季語運用", score: kigoScore, commentZh: hasKigo ? "有呼應題目意象或季語。" : "建議更明確融入指定季語或季節畫面。" },
        { nameZh: "語彙與助詞自然度", score: natScore, commentZh: "使用假名與漢字搭配自然。" },
        { nameZh: "主題契合與創意", score: imgScore, commentZh: "已能圍繞本次情景展開創作。" }
      ];
      strengths = `作品字數為 ${len} 字，已具備${p.mode === "tanka" ? "短歌" : "俳句"}的基本節奏與日語情景表達。`;
      improvements = `（訪客模式本地評估）建議核對每一句的假名拍數是否貼近 ${p.mode === "tanka" ? "5・7・5・7・7" : "5・7・5"}；若登入銘傳大學帳號並連線後端 AI，可獲得逐字助詞分析與專屬詩意潤飾。`;
      feedbackJa = `季節の情景をとらえた素敵な試みです。拍数（${p.mode === "tanka" ? "5・7・5・7・7" : "5・7・5"}）を意識して声に出して読むと、さらにリズムが整います。`;
      corrected = p.sampleTanka || p.sampleHaiku || submission;
    } else {
      const diffLv = Number(p.difficulty) || 1;
      const lenTarget = diffLv >= 4 ? 160 : diffLv >= 3 ? 150 : 80;
      const taskScore = len >= lenTarget ? 5 : len >= lenTarget * 0.6 ? 4 : len >= 40 ? 3 : 2;
      const gramScore = /[\u3040-\u309f]/.test(clean) && /[。、]/.test(clean) ? 4 : 3;
      const rangeScore = Math.min(5, 2 + Math.min(2, connectorHits) + (len >= lenTarget ? 1 : 0));
      const regScore = diffLv >= 4
        ? Math.min(5, 2 + Math.min(3, keigoHits))
        : Math.min(5, 2 + Math.min(3, politeHits));
      total = Math.min(96, Math.max(45, Math.round(((taskScore + gramScore + rangeScore + regScore) / 20) * 100)));
      level = diffLv >= 5 && total >= 82 ? "C1" : diffLv >= 4 && total >= 78 ? "B2" : total >= 72 ? "B1" : "A2";
      dims = [
        { nameZh: "內容構成與任務達成", score: taskScore, commentZh: `篇幅 ${len} 字，段落資訊${len >= lenTarget ? "充實" : "可再補充細節"}。` },
        { nameZh: "文法與助詞準確度", score: gramScore, commentZh: "基本句型與標點完整。" },
        { nameZh: "語彙與表達多樣性", score: rangeScore, commentZh: `偵測到 ${connectorHits} 次論理或書信接續表現。` },
        { nameZh: "文體與敬語適切度", score: regScore, commentZh: diffLv >= 4 ? `偵測到 ${keigoHits} 處商務敬語表現。` : `偵測到 ${politeHits} 處丁寧表現。` }
      ];
      strengths = `已依 Lv.${diffLv} 改編題目完成 ${len} 字日語作答，具備基本構成與文體意識。`;
      improvements = `（訪客模式本地評估）${diffLv >= 4 && keigoHits < 2 ? "建議多運用社外緩衝語（恐れ入りますが）與謙讓語（いたします／申し上げます）。" : "可再核對前後文體一致性與細節條件。"} 登入銘傳大學帳號並啟動後端即可由 AI 教授逐句添削。`;
      feedbackJa = `課題の趣旨に沿って丁寧に書けています。敬語や接続表現の使い分けをさらに磨くと、より説得力のある日本語になります。`;
      corrected = p.modelExampleJa || submission;
    }

    return {
      totalScore: total,
      estimatedLevel: level,
      dimensions: dims,
      strengthsZh: strengths,
      improvementsZh: improvements,
      feedbackJa,
      correctedExampleJa: corrected,
      source: "訪客本地體驗評估"
    };
  }

  async function requestCreativePrompt() {
    if (!state.currentUser) {
      alert("請先登入銘傳大學帳號或使用訪客模式再開始演習。");
      return;
    }
    const errEl = document.getElementById("studioPromptError");
    errEl.hidden = true;
    const btn = document.getElementById("generateCreativePromptBtn");
    btn.disabled = true;

    const modeTitle = getStudioModeLabel(studioState.mode);
    const canCallLiveAI = isGuestUser() || Boolean(fb.auth?.currentUser);

    showLoading(
      `AI 正在生成${modeTitle}新題目…`,
      studioState.mode === "writing"
        ? `正在準備 ${STUDIO_DIFF_LABELS[studioState.difficulty]} 的標準範例與改編新情境…`
        : "正在構思全新主題、季語與參考示範作品…",
      35
    );

    try {
      let promptObj;
      if (canCallLiveAI) {
        try {
          const data = await callBackendAPI("/api/ai/creative-prompt", {
            mode: studioState.mode,
            difficulty: studioState.difficulty,
            previousTopics: studioState.recentTopics.slice(-8),
            nonce: String(Date.now())
          });
          const p = data.promptData || {};
          promptObj = {
            ...p,
            mode: studioState.mode,
            difficulty: studioState.difficulty,
            source: data.source || "AI"
          };
        } catch (aiErr) {
          // 僅當訪客在未啟動本機後端時（例如純靜態 GitHub Pages）平滑退回內建體驗題庫
          if (isGuestUser() && !String(aiErr.message || "").includes("上限")) {
            console.warn("Guest live AI unavailable, falling back to local prompt:", aiErr);
            promptObj = pickGuestCreativePrompt(studioState.mode, studioState.difficulty);
            errEl.textContent = `（提示：未連線到本機 AI 後端，已暫時切換為內建體驗題目；若要即時 AI 出題請開啟 http://localhost:8000/）`;
            errEl.hidden = false;
          } else {
            throw aiErr;
          }
        }
      } else {
        await sleep(280);
        promptObj = pickGuestCreativePrompt(studioState.mode, studioState.difficulty);
      }
      updateLoading("題目生成完成，正在排版呈現…", 90);
      studioState.currentPrompt = promptObj;
      if (promptObj.titleJa || promptObj.titleZh) {
        studioState.recentTopics.push(promptObj.titleJa || promptObj.titleZh);
      }
      renderCreativePrompt(studioState.currentPrompt);
      document.getElementById("creativeResultCard").hidden = true;
      document.getElementById("creativeInput").value = "";
      updateCreativeCharCount();
      await sleep(160);
    } catch (err) {
      errEl.textContent = `AI 出題失敗：${err.message}（請確認後端伺服器已啟動且使用 @me.mcu.edu.tw 帳號登入）`;
      errEl.hidden = false;
    } finally {
      hideLoading();
      btn.disabled = false;
    }
  }

  function renderCreativePrompt(p) {
    const body = document.getElementById("studioPromptBody");
    const wGrid = document.getElementById("writingPromptGrid");
    const pBox = document.getElementById("poetryPromptBox");
    const editor = document.getElementById("studioEditorCard");
    const editorTitle = document.getElementById("studioEditorTitle");
    const inputLabel = document.getElementById("creativeInputLabel");
    const inputEl = document.getElementById("creativeInput");

    body.hidden = false;
    editor.hidden = false;

    if (p.mode === "writing") {
      wGrid.hidden = false;
      pBox.hidden = true;
      document.getElementById("wModelTitle").textContent = `${p.titleZh || ""} ${p.titleJa ? `／ ${p.titleJa}` : ""}`;
      document.getElementById("wModelScenario").textContent = `${p.exampleScenarioZh || ""}（${p.exampleScenarioJa || ""}）`;
      document.getElementById("wModelText").textContent = p.modelExampleJa || "";
      document.getElementById("wKeyExprList").innerHTML = (p.keyExpressions || []).map((k) =>
        `<li><strong lang="ja">${escapeHtml(k.expr || "")}</strong>：${escapeHtml(k.noteZh || "")}</li>`
      ).join("");
      document.getElementById("wArrangedTitle").textContent = `請依上方範例結構，完成以下改編情境寫作（${p.cefrRange || ""}）`;
      document.getElementById("wArrangedJa").textContent = p.arrangedScenarioJa || "";
      document.getElementById("wArrangedZh").textContent = p.arrangedScenarioZh || "";
      document.getElementById("wReqList").innerHTML = (p.requirementsZh || []).map((r) =>
        `<li>${escapeHtml(r)}</li>`
      ).join("");
      editorTitle.textContent = `實戰寫作區：${p.levelLabel || STUDIO_DIFF_LABELS[p.difficulty]}`;
      inputLabel.textContent = "請根據右側「AI 改編新題目」以日語撰寫（請勿直接照抄左側範例）：";
      inputEl.rows = 8;
      inputEl.placeholder = p.difficulty >= 4
        ? "例：\n件名：〇〇のご案内について\n\n株式会社〇〇\n〇〇部 〇〇様\n\nいつも大変お世話になっております。..."
        : "請在此以日語作答…";
    } else {
      wGrid.hidden = true;
      pBox.hidden = false;
      const isTanka = p.mode === "tanka";
      document.getElementById("pKigoTag").textContent = isTanka
        ? `意象／主題：${p.seasonWord || "自由季節"}`
        : `指定季語：${p.kigo || "季語"}`;
      document.getElementById("pRhythmTag").textContent = isTanka ? "5・7・5・7・7（31音）" : "5・7・5（17音）";
      document.getElementById("pTitle").textContent = `${p.titleZh || ""}（${p.titleJa || ""}）`;
      document.getElementById("pSceneJa").textContent = isTanka ? (p.themeJa || "") : (p.sceneJa || "");
      document.getElementById("pThemeZh").textContent = isTanka
        ? (p.themeZh || "")
        : `${p.kigoMeaningZh ? `【季語解說】${p.kigoMeaningZh}　` : ""}${p.themeZh || ""}`;
      document.getElementById("pSampleVerse").textContent = isTanka ? (p.sampleTanka || "") : (p.sampleHaiku || "");
      document.getElementById("pSampleNote").textContent = p.sampleNoteZh || "";
      document.getElementById("pTipsList").innerHTML = (p.tipsZh || []).map((tip) =>
        `<li>${escapeHtml(tip)}</li>`
      ).join("");
      editorTitle.textContent = isTanka ? "我的短歌創作（五・七・五・七・七）" : "我的俳句創作（五・七・五）";
      inputLabel.textContent = isTanka
        ? "請以日語寫下一首短歌（建議用空白或換行分隔 5・7・5・7・7 五句）："
        : "請融入指定季語寫下一首俳句（建議用空白或換行分隔 5・7・5 三句）：";
      inputEl.rows = 4;
      inputEl.placeholder = isTanka
        ? "例：白い息 冬の夕暮れ 駅の前 届かぬ言葉 雪に溶けゆく"
        : "例：初雪や 静かな窓に 息白し";
    }
  }

  async function submitCreativeWork() {
    const p = studioState.currentPrompt;
    if (!p) {
      alert("請先點擊「AI 生成新題目」產生本次題目。");
      return;
    }
    const submission = (document.getElementById("creativeInput").value || "").trim();
    if (!submission) {
      alert("請先輸入您的日語作品再提交批改。");
      return;
    }

    const btn = document.getElementById("submitCreativeBtn");
    btn.disabled = true;
    const canCallLiveAI = isGuestUser() || Boolean(fb.auth?.currentUser);
    showLoading(
      "AI 教授正在批改與添削…",
      "正在分析日語文法、助詞、敬語／音律並撰寫潤飾示範版…",
      42
    );

    try {
      const promptDetail = p.mode === "writing"
        ? `${p.arrangedScenarioJa || ""}\n${p.arrangedScenarioZh || ""}`
        : `${p.themeJa || p.sceneJa || ""}\n${p.themeZh || ""}`;
      const kigoOrTheme = p.kigo || p.seasonWord || p.levelLabel || "";

      let ev = {};
      let aiSource = "AI";
      if (canCallLiveAI) {
        try {
          const data = await callBackendAPI("/api/ai/evaluate-creative", {
            mode: p.mode,
            difficulty: p.difficulty || 1,
            promptTitle: p.titleJa || p.titleZh || "",
            promptDetail,
            kigoOrTheme,
            submission
          });
          ev = data.evaluation || {};
          aiSource = data.source || "AI";
        } catch (aiErr) {
          if (isGuestUser() && !String(aiErr.message || "").includes("上限")) {
            console.warn("Guest live AI eval unavailable, using local fallback:", aiErr);
            ev = evaluateGuestCreativeLocally(p, submission);
            aiSource = ev.source || "訪客本地體驗評估";
          } else {
            throw aiErr;
          }
        }
      } else {
        await sleep(320);
        ev = evaluateGuestCreativeLocally(p, submission);
        aiSource = ev.source || "訪客本地體驗評估";
      }
      updateLoading(isGuestUser() ? "批改完成，正在保存至本機體驗紀錄…" : "批改完成，正在自動上傳至 Firebase 雲端…", 84);
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
      const submissionId = `WR-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${Math.floor(1000 + Math.random() * 9000)}`;

      const record = {
        submissionId,
        dateStr,
        createdAt: now.toISOString(),
        mode: p.mode,
        difficulty: p.mode === "writing" ? (p.difficulty || 1) : 0,
        levelLabel: p.mode === "writing" ? (p.levelLabel || STUDIO_DIFF_LABELS[p.difficulty]) : getStudioModeLabel(p.mode),
        promptTitle: p.titleZh || p.titleJa || getStudioModeLabel(p.mode),
        promptDetail,
        kigoOrTheme,
        modelExampleJa: p.modelExampleJa || p.sampleTanka || p.sampleHaiku || "",
        submission,
        totalScore: Math.min(100, Math.max(0, Math.round(Number(ev.totalScore) || 0))),
        estimatedLevel: ev.estimatedLevel || "B1",
        dimensions: Array.isArray(ev.dimensions) ? ev.dimensions : [],
        strengthsZh: ev.strengthsZh || "",
        improvementsZh: ev.improvementsZh || "",
        feedbackJa: ev.feedbackJa || "",
        correctedExampleJa: ev.correctedExampleJa || "",
        aiSource,
        syncedToCloud: false
      };

      const users = loadUsers();
      let cloudOk = false;
      if (state.currentUser && users[state.currentUser]) {
        users[state.currentUser].creativeHistory = users[state.currentUser].creativeHistory || [];
        users[state.currentUser].creativeHistory.unshift(record);
        saveUsers(users);
        cloudOk = await syncCreativeToFirestore(users[state.currentUser], record);
        record.syncedToCloud = cloudOk;
        updateWritingDifficultyBadges(users[state.currentUser].creativeHistory);
        renderCreativeHistoryTable(users[state.currentUser].creativeHistory);
      }

      updateLoading("完成！", 100);
      await sleep(160);
      renderCreativeEvaluationCard(record);
      document.getElementById("creativeResultCard").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      alert(`AI 批改失敗：${err.message}`);
    } finally {
      hideLoading();
      btn.disabled = false;
    }
  }

  function renderCreativeEvaluationCard(rec) {
    const card = document.getElementById("creativeResultCard");
    card.hidden = false;
    document.getElementById("creativeResTitle").textContent = `${rec.levelLabel} — ${rec.promptTitle}`;
    document.getElementById("creativeResMeta").textContent = `提交時間：${rec.dateStr} ｜ 編號：${rec.submissionId}`;
    document.getElementById("creativeResScore").textContent = `${rec.totalScore} 分 ｜ ${rec.estimatedLevel}`;
    document.getElementById("creativeResDims").innerHTML = (rec.dimensions || []).map((d) => `
      <div class="rubric-score-card">
        <strong>${escapeHtml(d.nameZh || "")}</strong>
        <div class="rs-val">${Number(d.score) || 0} / 5</div>
        <p class="muted" style="font-size:0.78rem; margin-top:0.25rem;">${escapeHtml(d.commentZh || "")}</p>
      </div>
    `).join("");
    document.getElementById("creativeResStrength").textContent = rec.strengthsZh || "—";
    document.getElementById("creativeResImprove").textContent = rec.improvementsZh || "—";
    document.getElementById("creativeResJa").textContent = rec.feedbackJa || "—";
    document.getElementById("creativeResCorrected").textContent = rec.correctedExampleJa || "—";
    document.getElementById("creativeCloudSyncNote").innerHTML = isGuestUser()
      ? `<span class="muted">訪客體驗模式：此紀錄僅保存於本機瀏覽器，不會上傳至正式班級雲端資料庫。</span>`
      : rec.syncedToCloud
        ? `<span class="status-ok">✔ 已自動上傳至 Firebase 雲端資料庫（教師可即時查閱成效）</span>`
        : `⏳ 已存於本機（登入並開啟 Firebase 規則後將自動同步雲端）`;
  }

  function renderCreativeHistoryTable(list) {
    const tbody = document.getElementById("creativeHistoryBody");
    if (!tbody) return;
    if (!list || !list.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="muted">尚無短歌・俳句或寫作演習紀錄，完成後會自動保存並上傳雲端。</td></tr>`;
      return;
    }
    tbody.innerHTML = list.map((rec, idx) => `<tr>
      <td>${escapeHtml(rec.dateStr || "")}</td>
      <td>${escapeHtml(getStudioModeLabel(rec.mode))}</td>
      <td>${rec.mode === "writing" ? `Lv.${rec.difficulty}` : "創作遊戲"}</td>
      <td>${escapeHtml(rec.promptTitle || "")}</td>
      <td><strong>${rec.totalScore ?? "—"} 分</strong> <span class="level-tag-sm">${escapeHtml(rec.estimatedLevel || "—")}</span></td>
      <td>${rec.syncedToCloud ? `<span class="status-ok">✔ 雲端＋本地</span>` : `<span class="muted">⏳ 待同步</span>`}</td>
      <td><button type="button" class="btn btn-outline btn-sm creative-view-btn" data-cidx="${idx}">檢視批改</button></td>
    </tr>`).join("");

    tbody.querySelectorAll(".creative-view-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hit = list[Number(btn.dataset.cidx)];
        if (hit) {
          renderCreativeEvaluationCard(hit);
          document.getElementById("creativeResultCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      });
    });
  }

  function bindCreativeStudioEvents() {
    document.querySelectorAll(".studio-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        studioState.mode = tab.dataset.studioMode;
        studioState.currentPrompt = null;
        document.querySelectorAll(".studio-tab").forEach((b) => {
          const active = b === tab;
          b.classList.toggle("active", active);
          b.setAttribute("aria-selected", String(active));
        });
        document.getElementById("studioPromptBody").hidden = true;
        document.getElementById("studioEditorCard").hidden = true;
        document.getElementById("creativeResultCard").hidden = true;
        document.getElementById("studioPromptError").hidden = true;
        updateStudioHeaderUI();
      });
    });

    document.querySelectorAll(".diff-step").forEach((btn) => {
      btn.addEventListener("click", () => {
        studioState.difficulty = Number(btn.dataset.diff) || 1;
        studioState.currentPrompt = null;
        document.querySelectorAll(".diff-step").forEach((b) => b.classList.toggle("active", b === btn));
        document.getElementById("studioPromptBody").hidden = true;
        document.getElementById("studioEditorCard").hidden = true;
        document.getElementById("creativeResultCard").hidden = true;
        updateStudioHeaderUI();
      });
    });

    const genBtn = document.getElementById("generateCreativePromptBtn");
    if (genBtn) genBtn.addEventListener("click", requestCreativePrompt);

    const nextBtn = document.getElementById("nextCreativePromptBtn");
    if (nextBtn) nextBtn.addEventListener("click", requestCreativePrompt);

    const inputEl = document.getElementById("creativeInput");
    if (inputEl) inputEl.addEventListener("input", updateCreativeCharCount);

    const clearBtn = document.getElementById("clearCreativeInputBtn");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        document.getElementById("creativeInput").value = "";
        updateCreativeCharCount();
      });
    }

    const submitBtn = document.getElementById("submitCreativeBtn");
    if (submitBtn) submitBtn.addEventListener("click", submitCreativeWork);

    updateStudioHeaderUI();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
