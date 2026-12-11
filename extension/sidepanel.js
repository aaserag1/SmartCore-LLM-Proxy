const STRINGS = {
  ar: {
    connected: "متصل بـ SmartCore",
    disconnected: "غير متصل",
    studioUrlLabel: "رابط SmartCore Studio",
    tokenLabel: "توكن الربط المحلي (Pairing Token)",
    saveToChatLabel: "حفظ المحادثات في SmartCore Studio",
    floatingWidgetLabel: "إظهار الشريط العائم عند التحديد + الزر السريع (Muse)",
    connectBtn: "حفظ والاتصال",
    refreshBtn: "تحديث",
    tabCompanion: "مساعد الصفحة",
    tabBridge: "جسر الشات المفتوح",
    quickSummarize: "تلخيص الصفحة",
    quickExplain: "شرح المحدد",
    quickTranslate: "ترجمة عربي",
    quickPoints: "أهم النقاط",
    quickRewrite: "صياغة",
    quickExtract: "استخراج",
    modelLabel: "الموديل:",
    promptPlaceholder: "اسأل عن هذه الصفحة أو اكتب أي طلب...",
    sendBtn: "إرسال",
    copyBtn: "نسخ",
    copiedBtn: "تم ✓",
    currentTabTitle: "التبويب الحالي",
    attachBtn: "ربط التبويب بالجسر",
    detachBtn: "فصل",
    attachedListTitle: "التبويبات المربوطة",
    bridgeSafetyNote:
      "أي تبويب مربوط يتيح لـ SmartCore إرسال البرومبت واستلام الرد محليًا على جهازك. لو ظهر CAPTCHA أو تسجيل دخول، أكمله يدويًا في التبويب.",
    noAttachedTabs: "لا توجد تبويبات مربوطة بعد.",
    enableBtn: "تفعيل",
    pauseBtn: "إيقاف مؤقت",
    selectionPrefix: "محدد:",
  },
  en: {
    connected: "Connected",
    disconnected: "Disconnected",
    studioUrlLabel: "SmartCore Studio URL",
    tokenLabel: "Local Pairing Token",
    saveToChatLabel: "Sync chats to SmartCore Studio history",
    floatingWidgetLabel: "Show Floating Selection Bar & Quick Dot (Muse)",
    connectBtn: "Save & Connect",
    refreshBtn: "Refresh",
    tabCompanion: "Page Companion",
    tabBridge: "Web Chat Bridge",
    quickSummarize: "Summarize Page",
    quickExplain: "Explain Selection",
    quickTranslate: "Translate AR",
    quickPoints: "Key Points",
    quickRewrite: "Rewrite",
    quickExtract: "Extract",
    modelLabel: "Model:",
    promptPlaceholder: "Ask about this page or type a prompt...",
    sendBtn: "Send",
    copyBtn: "Copy",
    copiedBtn: "Copied ✓",
    currentTabTitle: "Current Tab",
    attachBtn: "Attach Tab to Bridge",
    detachBtn: "Detach",
    attachedListTitle: "Attached Bridge Tabs",
    bridgeSafetyNote:
      "Attached tabs allow local SmartCore Studio to send prompts and receive replies on your machine. Complete any login or CAPTCHA manually inside the tab.",
    noAttachedTabs: "No attached bridge tabs yet.",
    enableBtn: "Enable",
    pauseBtn: "Pause",
    selectionPrefix: "Selected:",
  },
};

let currentLang = "ar";
let currentSettings = {
  studioUrl: "http://127.0.0.1:4010",
  pairingToken: "",
  saveToChat: true,
  floatingWidgetEnabled: true,
  preferredModel: "",
};
let activeConversationId = null;
let currentPageContext = { title: "", url: "", selection: "", page_text: "" };
let isSending = false;
let userPickedAdapter = false;

function guessAdapterFromUrl(url) {
  const lower = (url || "").toLowerCase();
  if (lower.includes("chat.deepseek.com")) return "deepseek";
  if (lower.includes("gemini.google.com")) return "gemini";
  if (lower.includes("chatgpt.com") || lower.includes("chat.openai.com")) return "chatgpt";
  if (lower.includes("claude.ai")) return "claude";
  if (lower.includes("chat.qwen.ai")) return "qwen";
  if (lower.includes("huggingface.co/chat")) return "huggingchat";
  return "";
}

const el = (id) => document.getElementById(id);

function applyI18n() {
  const dict = STRINGS[currentLang];
  document.documentElement.lang = currentLang;
  document.documentElement.dir = currentLang === "ar" ? "rtl" : "ltr";
  el("langBtn").textContent = currentLang === "ar" ? "EN" : "ع";

  document.querySelectorAll("[data-i18n]").forEach((node) => {
    const key = node.getAttribute("data-i18n");
    if (key && dict[key]) node.textContent = dict[key];
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
    const key = node.getAttribute("data-i18n-placeholder");
    if (key && dict[key]) node.setAttribute("placeholder", dict[key]);
  });
}

async function fetchModels() {
  const base = currentSettings.studioUrl.replace(/\/$/, "");
  const select = el("modelSelect");
  const prev = select.value || currentSettings.preferredModel;
  try {
    const res = await fetch(`${base}/api/health`);
    if (!res.ok) throw new Error();
    const data = await res.json();
    const bridgeModels = Array.isArray(data.bridge_models) ? data.bridge_models : [];
    const baseModels = Array.isArray(data.models) ? data.models : [];
    const list = Array.from(new Set([...bridgeModels, ...baseModels]));
    const finalList = list.length > 0 ? list : ["smart-core"];
    select.innerHTML = "";
    finalList.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      select.appendChild(opt);
    });
    if (prev && finalList.includes(prev)) {
      select.value = prev;
    } else if (bridgeModels.length > 0 && !currentSettings.preferredModel) {
      select.value = bridgeModels[0];
    }
  } catch {
    if (select.options.length === 0) {
      const opt = document.createElement("option");
      opt.value = "smart-core";
      opt.textContent = "smart-core";
      select.appendChild(opt);
    }
  }
}

function updateSelectionBanner(selectionText) {
  const banner = el("selectionBanner");
  const clean = (selectionText || "").trim();
  if (!clean) {
    banner.textContent = "";
    banner.classList.add("hidden");
    return;
  }
  const dict = STRINGS[currentLang];
  banner.textContent = `${dict.selectionPrefix} ${clean.slice(0, 110)}`;
  banner.classList.remove("hidden");
}

async function readActiveTabContext() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  el("pageTitleText").textContent = tab.title || "Active Tab";
  el("pageUrlText").textContent = tab.url || "";
  const detected = guessAdapterFromUrl(tab.url || "");
  el("bridgeCurrentTitle").textContent = `${tab.title || "Tab"} — ${tab.url || ""}`;
  if (!userPickedAdapter) {
    el("adapterSelect").value = detected;
  }

  if (tab.url && tab.url.startsWith("http")) {
    try {
      const ctx = await chrome.tabs.sendMessage(tab.id, { type: "get_page_context" });
      if (ctx) {
        currentPageContext = ctx;
        el("pageTitleText").textContent = ctx.title || tab.title || "";
        el("pageUrlText").textContent = ctx.url || tab.url || "";
        updateSelectionBanner(ctx.selection || "");
      }
    } catch {
      currentPageContext = { title: tab.title || "", url: tab.url || "", selection: "", page_text: "" };
      updateSelectionBanner("");
    }
  }
}

function updateStatusBadge(connected, errorText = "") {
  const badge = el("statusBadge");
  const dict = STRINGS[currentLang];
  badge.textContent = connected ? dict.connected : dict.disconnected;
  badge.className = `badge ${connected ? "badge-on" : "badge-off"}`;
  const errEl = el("connError");
  if (errorText && !connected) {
    errEl.textContent = errorText;
    errEl.classList.remove("hidden");
  } else {
    errEl.classList.add("hidden");
  }
}

function renderAttachedTabs(attachedTabs) {
  const listEl = el("attachedTabsList");
  const dict = STRINGS[currentLang];
  listEl.innerHTML = "";
  if (!attachedTabs || attachedTabs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small";
    empty.textContent = dict.noAttachedTabs;
    listEl.appendChild(empty);
    return;
  }

  for (const t of attachedTabs) {
    const item = document.createElement("div");
    item.className = "tab-item";

    const info = document.createElement("div");
    info.style.minWidth = "0";
    info.style.flex = "1";
    const title = document.createElement("div");
    title.className = "page-title";
    title.textContent = t.title;
    const sub = document.createElement("div");
    sub.className = "muted small";
    sub.textContent = `bridge/ext:${t.tab_id} • ${t.adapter_id}`;
    info.append(title, sub);

    const actions = document.createElement("div");
    actions.className = "row-actions";

    const sitePick = document.createElement("select");
    sitePick.style.padding = "3px 5px";
    sitePick.style.fontSize = "11px";
    for (const id of ["gemini", "deepseek", "chatgpt", "claude", "qwen", "huggingchat", "custom"]) {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id;
      if (t.adapter_id === id) opt.selected = true;
      sitePick.appendChild(opt);
    }
    sitePick.onchange = async () => {
      await chrome.runtime.sendMessage({
        type: "set_tab_attached",
        tabId: Number(t.tab_id),
        attached: true,
        enabled: t.enabled,
        adapterId: sitePick.value,
        manualAdapter: true,
      });
      await refreshBridgeState();
    };

    const toggleBtn = document.createElement("button");
    toggleBtn.className = "ghost-btn";
    toggleBtn.textContent = t.enabled ? dict.pauseBtn : dict.enableBtn;
    toggleBtn.onclick = async () => {
      await chrome.runtime.sendMessage({
        type: "set_tab_attached",
        tabId: Number(t.tab_id),
        attached: true,
        enabled: !t.enabled,
        adapterId: t.adapter_id,
        manualAdapter: Boolean(t.manual_adapter),
      });
      await refreshBridgeState();
    };

    const detachBtn = document.createElement("button");
    detachBtn.className = "ghost-btn";
    detachBtn.textContent = dict.detachBtn;
    detachBtn.onclick = async () => {
      await chrome.runtime.sendMessage({
        type: "set_tab_attached",
        tabId: Number(t.tab_id),
        attached: false,
      });
      await refreshBridgeState();
    };

    actions.append(sitePick, toggleBtn, detachBtn);
    item.append(info, actions);
    listEl.appendChild(item);
  }
}

async function refreshBridgeState() {
  const state = await chrome.runtime.sendMessage({ type: "get_bridge_status" });
  updateStatusBadge(Boolean(state?.connected), state?.error || "");
  renderAttachedTabs(state?.attachedTabs || []);
  await fetchModels();
}

function appendBubble(role, text, meta = "") {
  const log = el("chatLog");
  const dict = STRINGS[currentLang];
  const node = document.createElement("div");
  node.className = `msg ${role === "user" ? "msg-user" : "msg-assistant"}`;
  const body = document.createElement("div");
  body.textContent = text;

  if (role === "assistant") {
    const header = document.createElement("div");
    header.className = "msg-meta";
    const modelSpan = document.createElement("span");
    modelSpan.textContent = meta || "SmartCore";
    const copyBtn = document.createElement("button");
    copyBtn.className = "copy-mini";
    copyBtn.textContent = dict.copyBtn;
    copyBtn.onclick = async () => {
      await navigator.clipboard.writeText(body.textContent || "");
      copyBtn.textContent = dict.copiedBtn;
      setTimeout(() => {
        copyBtn.textContent = dict.copyBtn;
      }, 1200);
    };
    header.append(modelSpan, copyBtn);
    node.appendChild(header);
  }

  node.appendChild(body);
  log.appendChild(node);
  log.scrollTop = log.scrollHeight;
  return body;
}

async function sendCompanion(mode = "ask", customPrompt = "", overrideContext = null) {
  if (isSending) return;
  const promptText = (customPrompt || el("promptInput").value || "").trim();
  if (!promptText && mode === "ask") return;

  await readActiveTabContext();
  if (overrideContext) {
    currentPageContext = { ...currentPageContext, ...overrideContext };
    updateSelectionBanner(currentPageContext.selection || "");
  }

  const dict = STRINGS[currentLang];
  const labelMap = {
    summarize: dict.quickSummarize,
    explain: dict.quickExplain,
    translate_ar: dict.quickTranslate,
    key_points: dict.quickPoints,
    rewrite: dict.quickRewrite,
    extract: dict.quickExtract,
  };
  const displayPrompt = promptText || labelMap[mode] || mode;

  el("promptInput").value = "";
  appendBubble("user", displayPrompt);
  const assistantBody = appendBubble("assistant", "...", el("modelSelect").value);

  isSending = true;
  el("sendBtn").disabled = true;

  const base = currentSettings.studioUrl.replace(/\/$/, "");
  try {
    const res = await fetch(`${base}/api/bridge/companion`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-SmartCore-Bridge-Token": currentSettings.pairingToken,
      },
      body: JSON.stringify({
        mode,
        prompt: promptText,
        page_title: currentPageContext.title,
        page_url: currentPageContext.url,
        selection: currentPageContext.selection,
        page_text: currentPageContext.page_text,
        model: el("modelSelect").value || "smart-core",
        conversation_id: activeConversationId,
        save_to_chat: Boolean(currentSettings.saveToChat),
        stream: true,
      }),
    });

    if (!res.ok || !res.body) {
      const errJson = await res.json().catch(() => ({ detail: res.statusText }));
      throw new Error(errJson.detail || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullText = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() || "";
      for (const block of blocks) {
        const dataLine = block.split("\n").find((l) => l.startsWith("data:"));
        if (!dataLine) continue;
        try {
          const ev = JSON.parse(dataLine.slice(5).trim());
          if (ev.type === "delta" && typeof ev.content === "string") {
            fullText += ev.content;
            assistantBody.textContent = fullText;
          } else if (ev.type === "replace" && typeof ev.content === "string") {
            fullText = ev.content;
            assistantBody.textContent = fullText;
          } else if (ev.type === "done") {
            if (ev.content) assistantBody.textContent = ev.content;
            if (ev.conversation_id) activeConversationId = ev.conversation_id;
          } else if (ev.type === "error") {
            assistantBody.textContent = `Error: ${ev.message}`;
          }
        } catch {}
      }
      el("chatLog").scrollTop = el("chatLog").scrollHeight;
    }
  } catch (err) {
    assistantBody.textContent = `Error: ${err.message}`;
  } finally {
    isSending = false;
    el("sendBtn").disabled = false;
  }
}

async function consumePendingAction(action) {
  if (!action) return;
  el("tabCompanionBtn").click();
  updateSelectionBanner(action.selection || "");
  if (action.auto_run && action.mode) {
    await sendCompanion(action.mode, action.prompt || "", action);
  } else if (action.selection) {
    el("promptInput").value = action.selection;
    el("promptInput").focus();
  }
}

async function init() {
  const stored = await chrome.storage.local.get([
    "studioUrl",
    "pairingToken",
    "lang",
    "saveToChat",
    "floatingWidgetEnabled",
    "preferredModel",
    "pendingCompanionAction",
  ]);
  currentLang = stored.lang || "ar";
  currentSettings = {
    studioUrl: stored.studioUrl || "http://127.0.0.1:4010",
    pairingToken: stored.pairingToken || "",
    saveToChat: stored.saveToChat !== false,
    floatingWidgetEnabled: stored.floatingWidgetEnabled !== false,
    preferredModel: stored.preferredModel || "",
  };

  el("studioUrlInput").value = currentSettings.studioUrl;
  el("tokenInput").value = currentSettings.pairingToken;
  el("saveChatCheck").checked = currentSettings.saveToChat;
  el("floatingWidgetCheck").checked = currentSettings.floatingWidgetEnabled;
  if (!currentSettings.pairingToken) {
    el("settingsPanel").classList.remove("hidden");
  }

  applyI18n();
  await readActiveTabContext();
  await refreshBridgeState();

  if (stored.pendingCompanionAction) {
    const pending = stored.pendingCompanionAction;
    await chrome.storage.local.remove("pendingCompanionAction");
    if (Date.now() - (pending.timestamp || 0) < 60000) {
      await consumePendingAction(pending);
    }
  }

  el("langBtn").onclick = async () => {
    currentLang = currentLang === "ar" ? "en" : "ar";
    await chrome.storage.local.set({ lang: currentLang });
    applyI18n();
    await refreshBridgeState();
  };

  el("settingsToggleBtn").onclick = () => {
    el("settingsPanel").classList.toggle("hidden");
  };

  el("floatingWidgetCheck").onchange = async () => {
    currentSettings.floatingWidgetEnabled = el("floatingWidgetCheck").checked;
    await chrome.storage.local.set({
      floatingWidgetEnabled: currentSettings.floatingWidgetEnabled,
    });
  };

  el("modelSelect").onchange = async () => {
    currentSettings.preferredModel = el("modelSelect").value;
    await chrome.storage.local.set({ preferredModel: currentSettings.preferredModel });
  };

  el("saveConnBtn").onclick = async () => {
    currentSettings = {
      ...currentSettings,
      studioUrl: el("studioUrlInput").value.trim() || "http://127.0.0.1:4010",
      pairingToken: el("tokenInput").value.trim(),
      saveToChat: el("saveChatCheck").checked,
      floatingWidgetEnabled: el("floatingWidgetCheck").checked,
    };
    await chrome.storage.local.set(currentSettings);
    await chrome.runtime.sendMessage({ type: "reconnect_bridge" });
    setTimeout(() => void refreshBridgeState(), 400);
  };

  el("refreshBtn").onclick = () => void refreshBridgeState();

  el("tabCompanionBtn").onclick = () => {
    el("tabCompanionBtn").classList.add("active");
    el("tabBridgeBtn").classList.remove("active");
    el("companionView").classList.remove("hidden");
    el("bridgeView").classList.add("hidden");
  };

  el("tabBridgeBtn").onclick = () => {
    el("tabBridgeBtn").classList.add("active");
    el("tabCompanionBtn").classList.remove("active");
    el("bridgeView").classList.remove("hidden");
    el("companionView").classList.add("hidden");
    void readActiveTabContext();
    void refreshBridgeState();
  };

  document.querySelectorAll(".chip-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-mode") || "ask";
      void sendCompanion(mode, "");
    });
  });

  el("sendBtn").onclick = () => void sendCompanion("ask");
  el("promptInput").onkeydown = (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      void sendCompanion("ask");
    }
  };

  el("adapterSelect").onchange = () => {
    userPickedAdapter = true;
  };

  el("attachCurrentBtn").onclick = async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url?.startsWith("http")) return;
    const picked = el("adapterSelect").value;
    const detected = guessAdapterFromUrl(tab.url);
    const chosenAdapter = picked || detected || undefined;
    const manualAdapter = Boolean(picked && detected && picked !== detected);
    await chrome.runtime.sendMessage({
      type: "set_tab_attached",
      tabId: tab.id,
      attached: true,
      enabled: true,
      adapterId: chosenAdapter,
      manualAdapter,
    });
    userPickedAdapter = false;
    await refreshBridgeState();
  };

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "bridge_ws_state") {
      updateStatusBadge(Boolean(msg.connected), msg.error || "");
      void refreshBridgeState();
    } else if (msg.type === "companion_trigger_action" && msg.action) {
      void chrome.storage.local.remove("pendingCompanionAction");
      void consumePendingAction(msg.action);
    }
  });

  if (chrome.tabs?.onActivated) {
    chrome.tabs.onActivated.addListener(() => {
      userPickedAdapter = false;
      void readActiveTabContext();
    });
  }
  if (chrome.tabs?.onUpdated) {
    chrome.tabs.onUpdated.addListener((_tabId, info) => {
      if (info.url || info.title || info.status === "complete") {
        void readActiveTabContext();
      }
    });
  }
}

void init();
