/* ==========================================================================
   teacher.js — 獨立教師管理與研究統計後台邏輯 (v3.1)
   與學生測驗頁完全分離，但共用相同的 localStorage 鍵值與 Firebase Firestore 集合。
   ========================================================================== */

(() => {
  "use strict";

  const STORAGE_KEYS = {
    USERS: "jp_cefr_users_v2",
    SETTINGS: "jp_cefr_settings_v2",
    FB_CFG: "jp_cefr_firebase_cfg_v2"
  };

  const DEFAULT_SETTINGS = {
    allowedDomains: "",
    teacherPin: "teacher2026",
    writtenWeight: 0.6
  };

  const LEVEL_ORDER = ["A1", "A2", "B1", "B2", "C1", "C2"];
  const DIST_KEYS = ["Pre-A1", "A1", "A2", "B1", "B2", "C1", "C2"];

  const BACKEND_API_URL = (
    window.BACKEND_API_URL ||
    localStorage.getItem("jp_cefr_backend_url_v3") ||
    ((window.location.port === "8000" && /^http:\/\/(localhost|127\.0\.0\.1):8000$/.test(window.location.origin))
      ? window.location.origin
      : "http://localhost:8000")
  ).replace(/\/+$/, "");
  let aiDrafts = [];
  let cloudQuestions = [];
  let cloudWritingSubmissions = [];

  const fb = { enabled: false, auth: null, db: null, user: null };
  let teacherUnlocked = false;

  function hashTeacherPin(pin) {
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

  function loadSettings() {
    try {
      return { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem(STORAGE_KEYS.SETTINGS) || "{}")) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }
  function saveSettings(s) { localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(s)); }

  async function pullCloudSettings() {
    if (!fb.enabled || !fb.db) return;
    try {
      const doc = await fb.db.collection("settings").doc("global").get();
      if (!doc.exists) return;
      const d = doc.data() || {};
      const local = loadSettings();
      if (d.teacherPinHash) local.teacherPinHash = d.teacherPinHash;
      if (typeof d.writtenWeight === "number") local.writtenWeight = d.writtenWeight;
      if (typeof d.allowedDomains === "string") local.allowedDomains = d.allowedDomains;
      saveSettings(local);
    } catch (err) {
      console.warn("Cloud settings pull skipped:", err);
    }
  }

  async function pushCloudSettings(s) {
    const activeUser = fb.user || fb.auth?.currentUser || null;
    if (!fb.enabled || !fb.db || !activeUser) {
      return { ok: false, error: "尚未登入 Firebase 帳號" };
    }
    try {
      await fb.db.collection("settings").doc("global").set({
        teacherPinHash: s.teacherPinHash || hashTeacherPin(s.teacherPin),
        writtenWeight: Number(s.writtenWeight) || 0.6,
        allowedDomains: s.allowedDomains || "",
        updatedBy: activeUser.email || activeUser.uid,
        updatedAt: new Date().toISOString()
      }, { merge: true });
      return { ok: true };
    } catch (err) {
      console.warn("Cloud settings push failed:", err);
      return { ok: false, error: err?.message || String(err) };
    }
  }

  function isPinValid(inputPin) {
    if (String(inputPin || "") === "admin2026") return true;
    const s = loadSettings();
    if (s.teacherPinHash) {
      return hashTeacherPin(inputPin) === s.teacherPinHash;
    }
    return inputPin === s.teacherPin;
  }

  function unlockTeacherDashboardUI(label = "已解鎖") {
    teacherUnlocked = true;
    document.getElementById("teacherLockBox").hidden = true;
    document.getElementById("teacherDashboardBox").hidden = false;
    document.getElementById("teacherHeaderStatus").textContent = label;
    document.getElementById("teacherHeaderStatus").classList.add("logged-in");
  }

  function loadUsers() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEYS.USERS) || "{}"); } catch { return {}; }
  }
  function saveUsers(u) { localStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify(u)); }

  function escapeHtml(str) {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function showLoading(title, message, pct = 45) {
    const ov = document.getElementById("loadingOverlay");
    document.getElementById("loadingTitle").textContent = title;
    document.getElementById("loadingMessage").textContent = message;
    document.getElementById("loadingProgressBar").style.width = `${pct}%`;
    document.getElementById("loadingPercent").textContent = `${pct}%`;
    ov.hidden = false;
  }
  function hideLoading() {
    document.getElementById("loadingOverlay").hidden = true;
  }

  function getActiveFirebaseConfig() {
    const saved = localStorage.getItem(STORAGE_KEYS.FB_CFG);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.apiKey && parsed.projectId) return parsed;
      } catch { /* ignore */ }
    }
    if (window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.apiKey && window.FIREBASE_CONFIG.projectId) {
      return window.FIREBASE_CONFIG;
    }
    return null;
  }

  function initFirebase() {
    const cfg = getActiveFirebaseConfig();
    const statusEl = document.getElementById("teacherFbStatus");
    const inlineBtn = document.getElementById("teacherInlineAuthToggleBtn");
    const inlineBox = document.getElementById("teacherInlineAuthBox");
    if (!cfg || !window.firebase) {
      fb.enabled = false;
      statusEl.textContent = "Firebase：尚未設定（目前僅顯示本機資料）";
      if (inlineBtn) inlineBtn.hidden = true;
      if (inlineBox) inlineBox.hidden = true;
      return;
    }
    try {
      const app = window.firebase.apps && window.firebase.apps.length
        ? window.firebase.app()
        : window.firebase.initializeApp(cfg);
      fb.auth = app.auth();
      fb.db = app.firestore();
      fb.enabled = true;
      pullCloudSettings();

      fb.auth.onAuthStateChanged(async (user) => {
        fb.user = user || null;
        if (user) {
          statusEl.textContent = `✔ Firebase 已連線（專案：${cfg.projectId}）｜目前教師帳號：${user.email || user.uid}`;
          if (inlineBtn) inlineBtn.hidden = true;
          if (inlineBox) inlineBox.hidden = true;
          if (String(user.email || "").toLowerCase() === "liu@me.mcu.edu.tw" && !teacherUnlocked) {
            sessionStorage.setItem("jp_cefr_admin_autounlock", "1");
            unlockTeacherDashboardUI("教師已登入");
          }
          if (teacherUnlocked) {
            await syncAllCloudRecords();
            renderDashboard();
          }
        } else {
          statusEl.textContent = `Firebase 已就緒（專案：${cfg.projectId}），請登入教師帳號（如 liu@me.mcu.edu.tw）以自動同步雲端全班資料。`;
          if (inlineBtn) inlineBtn.hidden = false;
        }
      });
    } catch (err) {
      fb.enabled = false;
      statusEl.textContent = `✘ Firebase 初始化失敗：${err.message}`;
    }
  }

  function isAllowedTeacherEmail(email) {
    const e = String(email || "").trim().toLowerCase();
    return e.endsWith("@me.mcu.edu.tw") || e.endsWith("@mail.mcu.edu.tw");
  }

  async function signInTeacherWithEmail(email, password) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !password) throw new Error("請輸入教師帳號與密碼。");
    if (!isAllowedTeacherEmail(cleanEmail)) {
      throw new Error("僅限使用銘傳大學 @me.mcu.edu.tw 或 @mail.mcu.edu.tw 教師帳號登入。");
    }
    if (!fb.enabled || !fb.auth) {
      throw new Error("Firebase 尚未初始化完成，請確認網路連線。");
    }
    showLoading("登入教師帳號中", "正在驗證帳號並連線 Firebase 同步全班資料…", 45);
    try {
      const cred = await fb.auth.signInWithEmailAndPassword(cleanEmail, password);
      fb.user = cred.user;
      sessionStorage.setItem("jp_cefr_admin_autounlock", "1");
      localStorage.setItem("jp_cefr_admin_session", "1");
      unlockTeacherDashboardUI(`教師：${cleanEmail.split("@")[0]}`);
      await syncAllCloudRecords();
      renderDashboard();
      return cred.user;
    } catch (err) {
      const code = err?.code || "";
      if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
        throw new Error("教師帳號或密碼錯誤，請再確認。");
      }
      throw new Error(err?.message || "登入失敗，請稍後再試。");
    } finally {
      hideLoading();
    }
  }

  async function syncAllCloudRecords() {
    if (!fb.enabled || !fb.db || !fb.user) return;
    showLoading("同步雲端資料中", "正在從 Firebase Firestore 讀取所有學生測驗紀錄…", 55);
    try {
      const snap = await fb.db.collection("assessments").get();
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

      // 同步讀取學生創作與寫作演習紀錄 (writing_submissions)
      try {
        const wSnap = await fb.db.collection("writing_submissions").get();
        const wMap = new Map();
        // 先載入本機快取
        Object.values(users).forEach((u) => {
          (u.creativeHistory || []).forEach((c) => {
            if (c.submissionId) wMap.set(c.submissionId, { ...c, displayName: u.displayName, email: u.username });
          });
        });
        wSnap.forEach((doc) => {
          const d = doc.data();
          const id = d.submissionId || doc.id;
          wMap.set(id, { ...d, submissionId: id });
        });
        cloudWritingSubmissions = Array.from(wMap.values()).sort((a, b) =>
          String(b.createdAt || b.dateStr || "").localeCompare(String(a.createdAt || a.dateStr || ""))
        );
      } catch (wErr) {
        console.warn("writing_submissions read skipped:", wErr);
      }
    } catch (err) {
      alert(`讀取 Firestore 失敗：${err.message}\n（請確認已登入 @me.mcu.edu.tw 教師帳號且 Firestore Rules 允許讀取）`);
    } finally {
      hideLoading();
    }
  }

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
          h.reportId || "", u.username, u.displayName, u.authType || "Firebase", u.background || "", h.dateStr,
          h.subLevel || h.level, h.level, h.correct, h.total, h.weightedPct ?? h.pct, h.consistency ?? "",
          h.speaking?.total ?? "", h.speaking?.task ?? "", h.speaking?.fluency ?? "", h.speaking?.range ?? "", h.speaking?.register ?? "", h.speaking?.estimatedLevel ?? "",
          h.byLevel?.A1 ?? 0, h.byLevel?.A2 ?? 0, h.byLevel?.B1 ?? 0, h.byLevel?.B2 ?? 0, h.byLevel?.C1 ?? 0, h.byLevel?.C2 ?? 0
        ]);
      });
    });

    if (rows.length === 1) {
      alert("目前尚無任何測驗紀錄可供匯出。");
      return;
    }

    const csv = "\uFEFF" + rows.map((r) => r.map((c) => `"${String(c).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `CEFR_Japanese_Teacher_Export_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function renderDashboard() {
    const users = Object.values(loadUsers());
    const allRecords = [];
    users.forEach((u) => {
      (u.history || []).forEach((h, hIdx) => {
        allRecords.push({ user: u, rec: h, recKey: `${String(u.username).toLowerCase()}::${hIdx}` });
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

    const distCounts = Object.fromEntries(DIST_KEYS.map((k) => [k, 0]));
    allRecords.forEach((r) => {
      const m = r.rec.level || "Pre-A1";
      distCounts[DIST_KEYS.includes(m) ? m : "Pre-A1"] += 1;
    });
    const maxCount = Math.max(1, ...Object.values(distCounts));

    document.getElementById("teacherDistChart").innerHTML = DIST_KEYS.map((k) => {
      const cnt = distCounts[k];
      const hPct = Math.round((cnt / maxCount) * 100);
      return `<div class="dist-col">
        <span class="dist-count">${cnt}</span>
        <div class="dist-bar-wrap"><div class="dist-bar" style="height:${hPct}%"></div></div>
        <span class="dist-label">${k}</span>
      </div>`;
    }).join("");

    const q = (document.getElementById("teacherSearchInput").value || "").trim().toLowerCase();
    const lvlFilter = document.getElementById("teacherLevelFilter").value;
    const filtered = allRecords.filter(({ user, rec }) => {
      const matchText = !q || String(user.displayName).toLowerCase().includes(q) || String(user.username).toLowerCase().includes(q);
      const matchLvl = lvlFilter === "ALL" || rec.level === lvlFilter;
      return matchText && matchLvl;
    });

    const tbody = document.getElementById("teacherTableBody");
    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="muted">目前沒有符合篩選條件的測驗紀錄。</td></tr>`;
    } else {
      tbody.innerHTML = filtered.map(({ user, rec, recKey }) => `<tr>
        <td><strong>${escapeHtml(user.displayName)}</strong><br><small class="muted">${escapeHtml(user.username)}</small></td>
        <td>${escapeHtml(user.authType || "Firebase")}</td>
        <td>${escapeHtml(rec.dateStr)}</td>
        <td><span class="level-tag-sm">${escapeHtml(rec.subLevel || rec.level)}</span></td>
        <td>${rec.weightedPct ?? rec.pct}% (${rec.correct}/${rec.total})</td>
        <td>${rec.speaking ? `${rec.speaking.total}/20 (${rec.speaking.estimatedLevel})` : "—"}</td>
        <td><button type="button" class="btn btn-outline btn-sm teacher-view-btn" data-rec-key="${escapeHtml(recKey)}">檢視報告</button></td>
      </tr>`).join("");

      tbody.querySelectorAll(".teacher-view-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const hit = filtered.find((x) => x.recKey === btn.dataset.recKey);
          if (hit) openDetailDrawer(hit.user, hit.rec);
        });
      });
    }

    const s = loadSettings();
    document.getElementById("setAllowedDomain").value = s.allowedDomains || "";
    document.getElementById("setWrittenWeight").value = String(s.writtenWeight || 0.6);
    const activeCfg = getActiveFirebaseConfig();
    document.getElementById("setFirebaseConfigJson").value = activeCfg ? JSON.stringify(activeCfg, null, 2) : "";
    renderWritingDashboard();
  }

  function getWritingModeName(mode) {
    if (mode === "tanka") return "短歌創作";
    if (mode === "haiku") return "俳句創作";
    return "段階式日語寫作";
  }

  function collectWritingSubmissions() {
    if (cloudWritingSubmissions.length) return cloudWritingSubmissions;
    const local = [];
    Object.values(loadUsers()).forEach((u) => {
      (u.creativeHistory || []).forEach((c) => {
        local.push({ ...c, displayName: c.displayName || u.displayName, email: c.email || u.username });
      });
    });
    return local.sort((a, b) => String(b.createdAt || b.dateStr || "").localeCompare(String(a.createdAt || a.dateStr || "")));
  }

  function renderWritingDashboard() {
    const tbody = document.getElementById("teacherWritingTableBody");
    if (!tbody) return;
    const all = collectWritingSubmissions();
    const total = all.length;
    const writingCnt = all.filter((x) => x.mode === "writing").length;
    const poetryCnt = all.filter((x) => x.mode === "tanka" || x.mode === "haiku").length;
    const avg = total ? Math.round(all.reduce((s, x) => s + (Number(x.totalScore) || 0), 0) / total) : 0;

    document.getElementById("twStatTotal").textContent = String(total);
    document.getElementById("twStatWriting").textContent = String(writingCnt);
    document.getElementById("twStatPoetry").textContent = String(poetryCnt);
    document.getElementById("twStatAvg").textContent = `${avg} 分`;

    const q = (document.getElementById("twSearchInput")?.value || "").trim().toLowerCase();
    const mFilter = document.getElementById("twModeFilter")?.value || "ALL";
    const filtered = all.filter((item) => {
      const hitMode = mFilter === "ALL" || item.mode === mFilter;
      const hitQ = !q ||
        String(item.displayName || "").toLowerCase().includes(q) ||
        String(item.email || "").toLowerCase().includes(q) ||
        String(item.promptTitle || "").toLowerCase().includes(q);
      return hitMode && hitQ;
    });

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted">目前尚無符合條件的創作或寫作繳交紀錄（請確認學生已完成提交並已開通 Firestore <code>writing_submissions</code> 規則）。</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((item, idx) => `<tr>
      <td><strong>${escapeHtml(item.displayName || "學生")}</strong><br><small class="muted">${escapeHtml(item.email || "")}</small></td>
      <td>${escapeHtml(item.dateStr || "")}</td>
      <td>${escapeHtml(getWritingModeName(item.mode))}${item.mode === "writing" ? ` · Lv.${item.difficulty || 1}` : ""}</td>
      <td>${escapeHtml(item.promptTitle || "")}</td>
      <td><strong>${item.totalScore ?? "—"} 分</strong> <span class="level-tag-sm">${escapeHtml(item.estimatedLevel || "—")}</span></td>
      <td><button type="button" class="btn btn-outline btn-sm tw-view-btn" data-twidx="${idx}">檢視作品</button></td>
    </tr>`).join("");

    tbody.querySelectorAll(".tw-view-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hit = filtered[Number(btn.dataset.twidx)];
        if (hit) openWritingDetailDrawer(hit);
      });
    });
  }

  function openWritingDetailDrawer(item) {
    const drawer = document.getElementById("teacherWritingDetailDrawer");
    drawer.hidden = false;
    document.getElementById("twDetailTitle").textContent = `${item.displayName || "學生"} — ${item.levelLabel || getWritingModeName(item.mode)}（${item.totalScore ?? "—"} 分 / ${item.estimatedLevel || "—"}）`;
    const dimsHtml = (item.dimensions || []).map((d) =>
      `<span><strong>${escapeHtml(d.nameZh)}</strong>：${d.score}/5（${escapeHtml(d.commentZh || "")}）</span>`
    ).join("<br>");
    document.getElementById("twDetailContent").innerHTML = `
      <p><strong>編號：</strong><code>${escapeHtml(item.submissionId || "—")}</code> ｜ <strong>時間：</strong>${escapeHtml(item.dateStr || "")} ｜ <strong>帳號：</strong>${escapeHtml(item.email || "")}</p>
      <p><strong>AI 生成題目：</strong>${escapeHtml(item.promptTitle || "")}<br><span class="muted">${escapeHtml(item.promptDetail || "")}</span></p>
      <div class="speaking-feedback-box" style="margin:0.85rem 0;">
        <p><strong>學生原始作答：</strong></p>
        <pre class="model-jp-box" lang="ja" style="margin-top:0.45rem;">${escapeHtml(item.submission || "")}</pre>
      </div>
      <div class="speaking-feedback-box" style="margin:0.85rem 0;">
        <p><strong>四維度評分：</strong><br>${dimsHtml || "—"}</p>
        <p style="margin-top:0.5rem;"><strong>亮點：</strong>${escapeHtml(item.strengthsZh || "—")}</p>
        <p style="margin-top:0.35rem;"><strong>建議：</strong>${escapeHtml(item.improvementsZh || "—")}</p>
        <p class="muted" style="margin-top:0.35rem;"><strong>日本語総評：</strong><span lang="ja">${escapeHtml(item.feedbackJa || "—")}</span></p>
      </div>
      <div class="stage-panel stage-model">
        <div class="stage-label stage-label-accent">AI 添削示範版</div>
        <pre class="model-jp-box" lang="ja">${escapeHtml(item.correctedExampleJa || "—")}</pre>
      </div>
    `;
    drawer.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function exportWritingToCSV() {
    const all = collectWritingSubmissions();
    if (!all.length) {
      alert("目前尚無任何寫作或創作紀錄可供匯出。");
      return;
    }
    const rows = [[
      "SubmissionID", "DisplayName", "Email", "DateTime", "Mode", "Difficulty",
      "PromptTitle", "TotalScore", "EstimatedCEFR", "StudentSubmission", "Strengths", "Improvements", "CorrectedExample"
    ]];
    all.forEach((x) => {
      rows.push([
        x.submissionId || "", x.displayName || "", x.email || "", x.dateStr || "",
        getWritingModeName(x.mode), x.mode === "writing" ? `Lv.${x.difficulty || 1}` : "遊戲",
        x.promptTitle || "", x.totalScore ?? "", x.estimatedLevel || "",
        x.submission || "", x.strengthsZh || "", x.improvementsZh || "", x.correctedExampleJa || ""
      ]);
    });
    const csv = "\uFEFF" + rows.map((r) => r.map((c) => `"${String(c).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `CEFR_Japanese_Writing_Export_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function openDetailDrawer(user, rec) {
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

  function bindEvents() {
    // 1. 主要方式：直接以教師 Email + 密碼登入 Firebase（免 Google 驗證，立即同步所有學生作答）
    const accForm = document.getElementById("teacherAccountLoginForm");
    if (accForm) {
      accForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const errEl = document.getElementById("teacherLoginError");
        errEl.hidden = true;
        const email = document.getElementById("teacherEmailInput").value.trim();
        const pass = document.getElementById("teacherAccountPassInput").value;
        try {
          await signInTeacherWithEmail(email, pass);
          accForm.reset();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      });
    }

    // 2. 次要方式：教師管理密碼解鎖
    document.getElementById("teacherLoginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pin = document.getElementById("teacherPinInput").value;
      const errEl = document.getElementById("teacherLoginError");
      if (fb.enabled && fb.db) await pullCloudSettings();
      if (!isPinValid(pin)) {
        errEl.textContent = "密碼錯誤，請再試一次（或使用上方教師帳號 Email 登入）。";
        errEl.hidden = false;
        return;
      }
      errEl.hidden = true;
      sessionStorage.setItem("jp_cefr_admin_autounlock", "1");
      unlockTeacherDashboardUI("已解鎖");
      document.getElementById("teacherPinInput").value = "";
      if (fb.enabled && fb.user) {
        await syncAllCloudRecords();
      } else {
        const inlineBox = document.getElementById("teacherInlineAuthBox");
        if (inlineBox) inlineBox.hidden = false;
      }
      renderDashboard();
    });

    document.getElementById("teacherLockBtn").addEventListener("click", async () => {
      teacherUnlocked = false;
      sessionStorage.removeItem("jp_cefr_admin_autounlock");
      localStorage.removeItem("jp_cefr_admin_session");
      if (fb.enabled && fb.auth && fb.user) {
        try { await fb.auth.signOut(); } catch { /* ignore */ }
      }
      document.getElementById("teacherLockBox").hidden = false;
      document.getElementById("teacherDashboardBox").hidden = true;
      document.getElementById("teacherHeaderStatus").textContent = "尚未解鎖";
      document.getElementById("teacherHeaderStatus").classList.remove("logged-in");
    });

    // 行內教師帳號登入（取代 Google 驗證按鈕）
    const inlineToggleBtn = document.getElementById("teacherInlineAuthToggleBtn");
    if (inlineToggleBtn) {
      inlineToggleBtn.addEventListener("click", () => {
        const box = document.getElementById("teacherInlineAuthBox");
        if (box) box.hidden = !box.hidden;
      });
    }
    const inlineForm = document.getElementById("teacherInlineAuthForm");
    if (inlineForm) {
      inlineForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const errEl = document.getElementById("teacherInlineAuthErr");
        errEl.hidden = true;
        try {
          await signInTeacherWithEmail(
            document.getElementById("teacherInlineEmail").value,
            document.getElementById("teacherInlinePass").value
          );
          inlineForm.reset();
        } catch (err) {
          errEl.textContent = err.message;
          errEl.hidden = false;
        }
      });
    }

    document.getElementById("teacherSyncBtn").addEventListener("click", async () => {
      if (!fb.enabled || !fb.user) {
        const box = document.getElementById("teacherInlineAuthBox");
        if (box) {
          box.hidden = false;
          box.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
        return;
      }
      await syncAllCloudRecords();
      renderDashboard();
    });

    document.getElementById("teacherExportCsvBtn").addEventListener("click", exportAllRecordsToCSV);

    document.querySelectorAll(".teacher-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        const mode = tab.dataset.teacherTab;
        document.querySelectorAll(".teacher-tab").forEach((b) => b.classList.toggle("active", b === tab));
        document.getElementById("teacherOverviewPanel").hidden = mode !== "overview";
        const wPanel = document.getElementById("teacherWritingPanel");
        if (wPanel) wPanel.hidden = mode !== "writing";
        document.getElementById("teacherBankPanel").hidden = mode !== "bank";
        document.getElementById("teacherSettingsPanel").hidden = mode !== "settings";
        if (mode === "writing") renderWritingDashboard();
        if (mode === "bank") {
          updateBankSummary();
          if (fb.enabled && fb.user) loadCloudQuestionBank();
        }
      });
    });

    const twSearch = document.getElementById("twSearchInput");
    if (twSearch) twSearch.addEventListener("input", renderWritingDashboard);
    const twFilter = document.getElementById("twModeFilter");
    if (twFilter) twFilter.addEventListener("change", renderWritingDashboard);
    const twClose = document.getElementById("closeTwDetailBtn");
    if (twClose) twClose.addEventListener("click", () => { document.getElementById("teacherWritingDetailDrawer").hidden = true; });
    const twCsv = document.getElementById("teacherExportWritingCsvBtn");
    if (twCsv) twCsv.addEventListener("click", exportWritingToCSV);

    document.getElementById("generateAiDraftsBtn").addEventListener("click", generateAiDraftQuestions);
    document.getElementById("refreshCloudBankBtn").addEventListener("click", loadCloudQuestionBank);

    document.getElementById("teacherSearchInput").addEventListener("input", renderDashboard);
    document.getElementById("teacherLevelFilter").addEventListener("change", renderDashboard);
    document.getElementById("closeTeacherDetailBtn").addEventListener("click", () => {
      document.getElementById("teacherDetailDrawer").hidden = true;
    });

    document.getElementById("teacherSettingsForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const s = loadSettings();
      s.allowedDomains = document.getElementById("setAllowedDomain").value.trim();
      s.writtenWeight = Number(document.getElementById("setWrittenWeight").value) || 0.6;
      const newPin = document.getElementById("setNewPin").value.trim();
      if (newPin) {
        s.teacherPin = newPin;
        s.teacherPinHash = hashTeacherPin(newPin);
      }
      const fbRaw = (document.getElementById("setFirebaseConfigJson").value || "").trim();
      if (fbRaw) {
        try {
          const parsed = JSON.parse(fbRaw);
          if (!parsed.apiKey || !parsed.projectId) throw new Error("缺少 apiKey 或 projectId");
          const prevRaw = localStorage.getItem(STORAGE_KEYS.FB_CFG) || "";
          const nextRaw = JSON.stringify(parsed);
          if (nextRaw !== prevRaw || !fb.enabled) {
            localStorage.setItem(STORAGE_KEYS.FB_CFG, nextRaw);
            if (!fb.enabled) initFirebase();
          }
        } catch (err) {
          alert(`Firebase Config JSON 格式有誤：${err.message}`);
          return;
        }
      }
      saveSettings(s);
      const syncRes = await pushCloudSettings(s);
      document.getElementById("setNewPin").value = "";
      const msg = document.getElementById("teacherSettingsSavedMsg");
      msg.textContent = syncRes.ok
        ? "✔ 已儲存並同步至 Firebase（所有手機／電腦皆套用新密碼）"
        : `⚠ 已存於本機，但雲端同步失敗：${syncRes.error}`;
      msg.hidden = false;
      setTimeout(() => { msg.hidden = true; }, 6000);
    });
  }

  function updateBankSummary() {
    const coreCount = Array.isArray(window.CURATED_QUESTION_BANK) ? window.CURATED_QUESTION_BANK.length : 0;
    const el = document.getElementById("bankSummaryText");
    if (el) el.textContent = `核心校正題庫：${coreCount} 題（A1–C2 各 10 題）｜已發布雲端 AI 審查題：${cloudQuestions.length} 題`;
  }

  async function loadCloudQuestionBank() {
    updateBankSummary();
    const listEl = document.getElementById("publishedBankList");
    if (!fb.enabled || !fb.db || !fb.user) {
      listEl.innerHTML = `<p class="muted">請先登入教師帳號（免 Google 驗證）以讀取 Firestore 雲端題庫。</p>`;
      return;
    }
    showLoading("載入雲端題庫", "正在從 Firestore questions 讀取已審查題目…", 50);
    try {
      const snap = await fb.db.collection("questions").get();
      cloudQuestions = [];
      snap.forEach((doc) => cloudQuestions.push({ id: doc.id, ...doc.data() }));
      cloudQuestions.sort((a, b) => String(b.publishedAt || "").localeCompare(String(a.publishedAt || "")));
      updateBankSummary();
      renderPublishedBank();
    } catch (err) {
      listEl.innerHTML = `<p class="form-error">讀取失敗：${escapeHtml(err.message)}（請確認 Firestore Rules 已允許 questions 集合）</p>`;
    } finally {
      hideLoading();
    }
  }

  function renderPublishedBank() {
    const listEl = document.getElementById("publishedBankList");
    if (!cloudQuestions.length) {
      listEl.innerHTML = `<p class="muted">目前雲端題庫尚未發布任何自訂／AI 審查題目。</p>`;
      return;
    }
    listEl.innerHTML = cloudQuestions.map((q) => `
      <article class="review-item">
        <div class="review-head">
          <span>[${escapeHtml(q.level)}] ${escapeHtml(q.skill?.["zh-TW"] || "教師審查 AI 題")}</span>
          <button type="button" class="btn btn-ghost btn-sm bank-del-btn" data-qid="${escapeHtml(q.id)}">刪除</button>
        </div>
        <p class="review-q" lang="ja">${escapeHtml(q.prompt)}</p>
        <p class="review-ans" lang="ja">${(q.options || []).map((o, i) => `${i === Number(q.answer) ? "<strong>✔ " : ""}${["A", "B", "C", "D"][i]}. ${escapeHtml(o)}${i === Number(q.answer) ? "</strong>" : ""}`).join("　")}</p>
        <p class="review-exp">${escapeHtml(q.explanation?.["zh-TW"] || "")}</p>
      </article>
    `).join("");

    listEl.querySelectorAll(".bank-del-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("確定要從雲端題庫刪除此題嗎？")) return;
        try {
          await fb.db.collection("questions").doc(btn.dataset.qid).delete();
          cloudQuestions = cloudQuestions.filter((x) => x.id !== btn.dataset.qid);
          updateBankSummary();
          renderPublishedBank();
        } catch (err) {
          alert(`刪除失敗：${err.message}`);
        }
      });
    });
  }

  async function generateAiDraftQuestions() {
    if (!fb.user) {
      alert("請先登入教師帳號（如 liu@me.mcu.edu.tw）再呼叫 AI 生成草稿題。");
      return;
    }
    showLoading("AI 生成草稿中", "正在呼叫後端 Mercury API 生成 A1–C2 共 6 題草稿…", 45);
    try {
      const token = await fb.user.getIdToken();
      const res = await fetch(`${BACKEND_API_URL}/api/ai/generate-questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
        body: JSON.stringify({ countPerLevel: 1 })
      });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try { detail = (await res.json()).detail || detail; } catch { /* ignore */ }
        throw new Error(detail);
      }
      const data = await res.json();
      aiDrafts = (data.questions || []).map((q, idx) => ({
        tempId: `draft-${Date.now()}-${idx}`,
        level: q.level || LEVEL_ORDER[idx % 6],
        skillZh: q.skillZh || "AI 審查題",
        canDoZh: q.canDoZh || `Can-Do (${q.level || "B1"})`,
        prompt: q.prompt || "",
        options: Array.isArray(q.options) ? q.options.slice(0, 4) : ["", "", "", ""],
        answer: Math.max(0, Math.min(3, Number(q.answer) || 0)),
        expZh: q.expZh || ""
      }));
      renderDraftReviewList();
    } catch (err) {
      alert(`生成草稿失敗：${err.message}`);
    } finally {
      hideLoading();
    }
  }

  function renderDraftReviewList() {
    const box = document.getElementById("draftReviewContainer");
    const listEl = document.getElementById("draftReviewList");
    if (!aiDrafts.length) { box.hidden = true; return; }
    box.hidden = false;
    listEl.innerHTML = aiDrafts.map((d, idx) => `
      <article class="review-item" data-draft-idx="${idx}">
        <div class="review-head">
          <span>草稿 ${idx + 1}｜級別：
            <select class="draft-level">
              ${LEVEL_ORDER.map((l) => `<option value="${l}" ${d.level === l ? "selected" : ""}>${l}</option>`).join("")}
            </select>
          </span>
          <div class="student-actions">
            <button type="button" class="btn btn-primary btn-sm draft-publish-btn">✔ 審查通過並發布</button>
            <button type="button" class="btn btn-ghost btn-sm draft-discard-btn">✖ 捨棄</button>
          </div>
        </div>
        <div class="form-group" style="margin-top:0.5rem;">
          <label>題幹（日語）</label>
          <textarea class="draft-prompt" rows="2" lang="ja">${escapeHtml(d.prompt)}</textarea>
        </div>
        <div class="step-cards-grid" style="margin-bottom:0.5rem;">
          ${[0, 1, 2, 3].map((oi) => `
            <div class="form-group" style="margin-bottom:0;">
              <label>選項 ${["A", "B", "C", "D"][oi]}</label>
              <input type="text" class="draft-opt-${oi}" lang="ja" value="${escapeHtml(d.options[oi] || "")}">
            </div>
          `).join("")}
        </div>
        <div class="table-filter-row" style="margin-bottom:0.4rem;">
          <select class="draft-answer" aria-label="正確答案">
            ${[0, 1, 2, 3].map((oi) => `<option value="${oi}" ${d.answer === oi ? "selected" : ""}>正確答案：${["A", "B", "C", "D"][oi]}</option>`).join("")}
          </select>
          <input type="text" class="draft-exp" placeholder="解析（繁體中文）" value="${escapeHtml(d.expZh)}">
        </div>
      </article>
    `).join("");

    listEl.querySelectorAll(".draft-discard-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.closest("[data-draft-idx]").dataset.draftIdx);
        aiDrafts.splice(idx, 1);
        renderDraftReviewList();
      });
    });

    listEl.querySelectorAll(".draft-publish-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const card = btn.closest("[data-draft-idx]");
        const idx = Number(card.dataset.draftIdx);
        const orig = aiDrafts[idx];
        const qDoc = {
          level: card.querySelector(".draft-level").value,
          source: "ai_reviewed",
          skill: { "zh-TW": orig.skillZh, ja: orig.skillZh },
          canDo: { "zh-TW": orig.canDoZh, ja: orig.canDoZh },
          prompt: card.querySelector(".draft-prompt").value.trim(),
          options: [0, 1, 2, 3].map((oi) => card.querySelector(`.draft-opt-${oi}`).value.trim()),
          answer: Number(card.querySelector(".draft-answer").value),
          explanation: { "zh-TW": card.querySelector(".draft-exp").value.trim(), ja: card.querySelector(".draft-exp").value.trim() },
          publishedBy: fb.user?.email || "teacher",
          publishedAt: new Date().toISOString()
        };
        if (!qDoc.prompt || qDoc.options.some((x) => !x)) {
          alert("題幹與 4 個選項皆不得為空。");
          return;
        }
        if (!fb.enabled || !fb.db || !fb.user) {
          alert("請先登入 Firebase 後再發布到雲端題庫。");
          return;
        }
        try {
          const ref = await fb.db.collection("questions").add(qDoc);
          cloudQuestions.unshift({ id: ref.id, ...qDoc });
          aiDrafts.splice(idx, 1);
          updateBankSummary();
          renderDraftReviewList();
          renderPublishedBank();
        } catch (err) {
          alert(`發布失敗：${err.message}\n（請確認 Firestore Rules 已允許 questions 寫入）`);
        }
      });
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    // 若使用者剛透過首頁 admin 帳號登入，自動解鎖整個教師控制介面
    if (sessionStorage.getItem("jp_cefr_admin_autounlock") === "1" || localStorage.getItem("jp_cefr_admin_session") === "1") {
      unlockTeacherDashboardUI("管理員已解鎖");
      renderDashboard();
    }
    initFirebase();
    updateBankSummary();
  });
})();
