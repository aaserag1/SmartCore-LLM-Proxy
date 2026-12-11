(() => {
  if (window.__smartcoreBridgeInjected) return;
  window.__smartcoreBridgeInjected = true;

  const CHALLENGE_PHRASES = [
    "verify you are human",
    "verify that you are human",
    "checking your browser before accessing",
    "human verification",
    "complete the security check",
    "confirm you're not a robot",
    "i am not a robot",
    "attention required! | cloudflare",
  ];

  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function detectHumanGate() {
    const title = (document.title || "").toLowerCase();
    const bodyText = ((document.body && document.body.innerText) || "").slice(0, 2500).toLowerCase();
    const combined = `${title}\n${bodyText}`;

    const challengeChecks = [
      "[class*='cf-turnstile']",
      "iframe[src*='challenges.cloudflare.com']",
      "iframe[src*='recaptcha']",
      "iframe[src*='hcaptcha']",
      "#challenge-running",
    ];
    for (const sel of challengeChecks) {
      try {
        if (document.querySelector(sel)) {
          return "Human verification / anti-bot challenge detected. Please complete it directly in this browser tab.";
        }
      } catch {}
    }

    if (title.startsWith("just a moment") || (combined.includes("just a moment") && bodyText.length < 700)) {
      return "Cloudflare challenge detected. Please complete it directly in this browser tab.";
    }
    for (const phrase of CHALLENGE_PHRASES) {
      if (combined.includes(phrase)) {
        return `Verification check (${phrase}) detected. Complete it manually in this tab and retry.`;
      }
    }

    if (document.querySelector("input[type='password']")) {
      return "Sign-in screen detected. Please log in inside this tab first.";
    }
    return null;
  }

  function queryFirstVisible(selectors) {
    for (const sel of selectors || []) {
      try {
        const list = document.querySelectorAll(sel);
        for (const el of list) {
          if (el.id === "__smartcore-muse-host" || el.closest("#__smartcore-muse-host")) continue;
          if (isVisible(el)) return el;
        }
      } catch {}
    }
    return null;
  }

  function cleanResponseText(raw) {
    return (raw || "")
      .replace(/^(?:json|javascript|python|bash|plaintext)\s*\n(?=\{)/gim, "")
      .replace(/\nCopy code\s*\n/gi, "\n")
      .trim();
  }

  function readResponses(selectors) {
    for (const sel of selectors || []) {
      try {
        const nodes = Array.from(document.querySelectorAll(sel)).filter(
          (el) => el.id !== "__smartcore-muse-host" && !el.closest("#__smartcore-muse-host")
        );
        const texts = nodes
          .map((el) => {
            const direct = (el.innerText || el.textContent || "").trim();
            if (direct) return cleanResponseText(direct);
            return el.shadowRoot ? cleanResponseText(el.shadowRoot.textContent || "") : "";
          })
          .filter(Boolean);
        if (texts.length > 0) return texts;
      } catch {}
    }
    return [];
  }

  function setNativeInputValue(el, value) {
    el.focus();
    if (el.isContentEditable) {
      try {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
        document.execCommand("insertText", false, value);
      } catch {}
      if (!el.innerText || !el.innerText.includes(value.slice(0, 12))) {
        el.textContent = value;
      }
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function triggerEnter(el) {
    const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
    el.dispatchEvent(new KeyboardEvent("keydown", opts));
    el.dispatchEvent(new KeyboardEvent("keypress", opts));
    el.dispatchEvent(new KeyboardEvent("keyup", opts));
  }

  async function runBridgePrompt({ request_id, adapter, prompt }) {
    const send = (payload) => chrome.runtime.sendMessage({ request_id, ...payload });

    const initialGate = detectHumanGate();
    if (initialGate) {
      send({ type: "prompt_needs_human", message: initialGate });
      return;
    }

    const inputEl = queryFirstVisible(adapter?.input_selectors || ["textarea", "[contenteditable='true']"]);
    if (!inputEl) {
      send({
        type: "prompt_error",
        message: "Could not locate a visible chat prompt input on this tab.",
      });
      return;
    }

    const baseline = readResponses(adapter?.response_selectors || []);
    const baselineCount = baseline.length;
    const baselineLast = baseline[baseline.length - 1] || "";

    setNativeInputValue(inputEl, prompt);
    await new Promise((r) => setTimeout(r, 350));

    const sendBtn = queryFirstVisible(adapter?.send_selectors || []);
    if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute("aria-disabled") !== "true") {
      sendBtn.click();
      await new Promise((r) => setTimeout(r, 200));
      const stillHasText = inputEl.isContentEditable
        ? (inputEl.innerText || "").trim().length > 0
        : (inputEl.value || "").trim().length > 0;
      if (stillHasText && adapter?.submit_on_enter !== false) {
        triggerEnter(inputEl);
      }
    } else if (adapter?.submit_on_enter !== false) {
      triggerEnter(inputEl);
    } else {
      send({ type: "prompt_error", message: "Could not click Send button on this tab." });
      return;
    }

    let emitted = "";
    let stableTicks = 0;
    const startedAt = Date.now();
    const firstByteMaxMs = 28000;
    const maxWaitMs = 120000;
    let lastProgressAt = 0;

    const timer = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const generating = Boolean(queryFirstVisible(adapter?.stop_selectors || []));
      if (generating && Date.now() - lastProgressAt > 8000) {
        // Keepalive: tells Studio the site is still thinking so its
        // first-byte / inter-delta timeouts do not fire prematurely.
        lastProgressAt = Date.now();
        send({ type: "prompt_progress" });
      }
      if (!emitted && !generating && elapsed > firstByteMaxMs) {
        clearInterval(timer);
        send({
          type: "prompt_error",
          message:
            "No response appeared in the browser tab within 28s. Make sure the correct site adapter (e.g. gemini / deepseek) is selected and you are signed in.",
        });
        return;
      }
      if (elapsed > maxWaitMs) {
        clearInterval(timer);
        if (emitted) {
          send({ type: "prompt_done", content: emitted });
        } else {
          send({ type: "prompt_error", message: "Timed out waiting for chat response in browser tab." });
        }
        return;
      }

      const gate = detectHumanGate();
      if (gate) {
        clearInterval(timer);
        send({ type: "prompt_needs_human", message: gate });
        return;
      }

      const responses = readResponses(adapter?.response_selectors || []);
      let latest = "";
      if (responses.length > baselineCount) {
        latest = responses[responses.length - 1];
      } else if (
        (baselineCount === 0 || adapter?.single_container) &&
        responses.length > 0 &&
        responses[responses.length - 1] !== baselineLast
      ) {
        latest = responses[responses.length - 1];
      }

      if (latest && latest !== emitted) {
        stableTicks = 0;
        if (!emitted || latest.startsWith(emitted)) {
          const delta = latest.slice(emitted.length);
          emitted = latest;
          if (delta) {
            send({ type: "prompt_delta", content: delta });
          }
        } else {
          emitted = latest;
          send({ type: "prompt_replace", content: latest });
        }
      } else if (emitted && !generating) {
        stableTicks += 1;
        if (stableTicks >= 6) {
          clearInterval(timer);
          send({ type: "prompt_done", content: emitted });
        }
      }
    }, 250);
  }

  function extractPageContext() {
    const selection = window.getSelection ? String(window.getSelection()).trim() : "";
    const text = ((document.body && document.body.innerText) || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 8000);
    return {
      title: document.title || "",
      url: window.location.href,
      selection: selection.slice(0, 4000),
      page_text: text,
    };
  }

  // --- Muse / Instinct / Dots Floating Shadow DOM Companion ---
  function initFloatingMuseCompanion() {
    if (typeof document === "undefined" || !document.documentElement) return;
    if (document.contentType && document.contentType !== "text/html") return;
    if (document.getElementById("__smartcore-muse-host")) return;

    let enabled = true;
    let dotDismissed = false;
    let lastSelectionText = "";
    let activePort = null;
    let inlineConversationId = null;

    const host = document.createElement("div");
    host.id = "__smartcore-muse-host";
    host.style.cssText =
      "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "open" });

    shadow.innerHTML = `
      <style>
        * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
        .sc-bar {
          position: fixed;
          display: none;
          align-items: center;
          gap: 4px;
          padding: 4px 6px;
          border-radius: 999px;
          background: rgba(9, 14, 28, 0.94);
          border: 1px solid rgba(52, 211, 153, 0.35);
          box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
          backdrop-filter: blur(14px);
          pointer-events: auto;
          direction: rtl;
        }
        .sc-bar.open { display: inline-flex; }
        .sc-pill-btn {
          border: none;
          background: transparent;
          color: #e2e8f0;
          padding: 5px 9px;
          border-radius: 999px;
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
        }
        .sc-pill-btn:hover { background: rgba(16, 185, 129, 0.2); color: #6ee7b7; }
        .sc-pill-brand {
          width: 22px;
          height: 22px;
          border-radius: 999px;
          background: linear-gradient(135deg, #34d399, #06b6d4);
          color: #020617;
          font-size: 10px;
          font-weight: 800;
          display: grid;
          place-items: center;
          margin-inline-end: 2px;
        }
        .sc-dot-wrap {
          position: fixed;
          right: 18px;
          bottom: 20px;
          pointer-events: auto;
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 8px;
          direction: rtl;
        }
        .sc-dot-wrap.hidden { display: none; }
        .sc-dot-btn {
          width: 38px;
          height: 38px;
          border-radius: 999px;
          border: 1px solid rgba(52, 211, 153, 0.45);
          background: rgba(9, 14, 28, 0.88);
          color: #6ee7b7;
          font-weight: 800;
          font-size: 12px;
          cursor: pointer;
          opacity: 0.78;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
          transition: transform 0.15s ease, opacity 0.15s ease;
        }
        .sc-dot-btn:hover { opacity: 1; transform: scale(1.06); }
        .sc-dot-menu {
          display: none;
          flex-direction: column;
          gap: 4px;
          min-width: 175px;
          padding: 8px;
          border-radius: 14px;
          background: rgba(9, 14, 28, 0.96);
          border: 1px solid #1e293b;
          box-shadow: 0 16px 38px rgba(0, 0, 0, 0.55);
          backdrop-filter: blur(16px);
        }
        .sc-dot-menu.open { display: flex; }
        .sc-menu-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 11px;
          font-weight: 700;
          color: #6ee7b7;
          padding: 2px 4px 6px;
          border-bottom: 1px solid #1e293b;
          margin-bottom: 2px;
        }
        .sc-menu-btn {
          text-align: start;
          border: none;
          background: transparent;
          color: #e2e8f0;
          font-size: 12px;
          padding: 6px 8px;
          border-radius: 8px;
          cursor: pointer;
        }
        .sc-menu-btn:hover { background: rgba(6, 182, 212, 0.14); color: #a5f3fc; }
        .sc-close-mini {
          border: none;
          background: transparent;
          color: #94a3b8;
          font-size: 14px;
          cursor: pointer;
          line-height: 1;
        }
        .sc-popover {
          position: fixed;
          right: 20px;
          bottom: 68px;
          width: 360px;
          max-width: calc(100vw - 32px);
          max-height: 70vh;
          display: none;
          flex-direction: column;
          border-radius: 16px;
          background: rgba(9, 14, 28, 0.96);
          border: 1px solid rgba(52, 211, 153, 0.35);
          box-shadow: 0 22px 48px rgba(0, 0, 0, 0.65);
          backdrop-filter: blur(18px);
          color: #e2e8f0;
          pointer-events: auto;
          direction: rtl;
          overflow: hidden;
        }
        .sc-popover.open { display: flex; }
        .sc-pop-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 10px 12px;
          border-bottom: 1px solid #1e293b;
          font-size: 12px;
          font-weight: 700;
        }
        .sc-pop-badge {
          font-size: 10px;
          font-weight: 600;
          color: #38bdf8;
          background: rgba(56, 189, 248, 0.12);
          padding: 2px 7px;
          border-radius: 999px;
          margin-inline-start: 6px;
        }
        .sc-pop-body {
          padding: 12px;
          overflow-y: auto;
          font-size: 12.5px;
          line-height: 1.6;
          white-space: pre-wrap;
          color: #f1f5f9;
          min-height: 76px;
          max-height: 320px;
        }
        .sc-pop-foot {
          display: flex;
          flex-direction: column;
          gap: 6px;
          padding: 8px 10px 10px;
          border-top: 1px solid #1e293b;
          background: rgba(2, 6, 23, 0.6);
        }
        .sc-pop-actions {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
        }
        .sc-pop-input-row {
          display: flex;
          gap: 6px;
        }
        .sc-pop-input {
          flex: 1;
          background: #020617;
          border: 1px solid #334155;
          color: #f1f5f9;
          border-radius: 8px;
          padding: 6px 8px;
          font-size: 12px;
        }
        .sc-pop-input:focus { outline: none; border-color: #10b981; }
        .sc-pop-send {
          border: none;
          background: #10b981;
          color: #020617;
          font-weight: 700;
          font-size: 11.5px;
          padding: 6px 10px;
          border-radius: 8px;
          cursor: pointer;
        }
        .sc-pop-ghost {
          border: 1px solid #334155;
          background: #0f172a;
          color: #cbd5e1;
          font-size: 11px;
          padding: 4px 8px;
          border-radius: 7px;
          cursor: pointer;
        }
        .sc-pop-ghost:hover { border-color: #10b981; color: #6ee7b7; }
      </style>

      <div id="scSelBar" class="sc-bar">
        <span class="sc-pill-brand">SC</span>
        <button class="sc-pill-btn" data-mode="explain">💡 شرح</button>
        <button class="sc-pill-btn" data-mode="translate_ar">🌐 ترجمة</button>
        <button class="sc-pill-btn" data-mode="rewrite">✍️ صياغة</button>
        <button class="sc-pill-btn" data-mode="summarize">📋 تلخيص</button>
        <button class="sc-pill-btn" data-mode="ask">💬 اسأل</button>
      </div>

      <div id="scPopover" class="sc-popover">
        <div class="sc-pop-head">
          <div>
            <span id="scPopTitle">SmartCore Muse</span>
            <span id="scPopModel" class="sc-pop-badge">auto</span>
          </div>
          <button id="scPopClose" class="sc-close-mini" title="إغلاق">×</button>
        </div>
        <div id="scPopBody" class="sc-pop-body">...</div>
        <div class="sc-pop-foot">
          <div class="sc-pop-actions">
            <button id="scPopCopy" class="sc-pop-ghost">نسخ الرد</button>
            <button id="scPopOpenSide" class="sc-pop-ghost">فتح في Side Panel</button>
          </div>
          <div class="sc-pop-input-row">
            <input id="scPopFollowInput" class="sc-pop-input" placeholder="اسأل متابعة على نفس الصفحة..." />
            <button id="scPopFollowSend" class="sc-pop-send">إرسال</button>
          </div>
        </div>
      </div>

      <div id="scDotWrap" class="sc-dot-wrap">
        <div id="scDotMenu" class="sc-dot-menu">
          <div class="sc-menu-head">
            <span>SmartCore Muse</span>
            <button id="scDotDismiss" class="sc-close-mini" title="إخفاء">×</button>
          </div>
          <button class="sc-menu-btn" data-mode="summarize">✨ تلخيص الصفحة</button>
          <button class="sc-menu-btn" data-mode="key_points">🎯 أهم النقاط</button>
          <button class="sc-menu-btn" data-mode="translate_ar">🌐 ترجمة للعربية</button>
          <button class="sc-menu-btn" data-mode="extract">🧩 استخراج الأكواد والبيانات</button>
          <button class="sc-menu-btn" data-mode="open_panel">📌 فتح المساعد الجانبي</button>
        </div>
        <button id="scDotBtn" class="sc-dot-btn" title="SmartCore Muse">SC</button>
      </div>
    `;

    document.documentElement.appendChild(host);

    const selBar = shadow.getElementById("scSelBar");
    const dotWrap = shadow.getElementById("scDotWrap");
    const dotBtn = shadow.getElementById("scDotBtn");
    const dotMenu = shadow.getElementById("scDotMenu");
    const dotDismiss = shadow.getElementById("scDotDismiss");
    const popover = shadow.getElementById("scPopover");
    const popTitle = shadow.getElementById("scPopTitle");
    const popModel = shadow.getElementById("scPopModel");
    const popBody = shadow.getElementById("scPopBody");
    const popClose = shadow.getElementById("scPopClose");
    const popCopy = shadow.getElementById("scPopCopy");
    const popOpenSide = shadow.getElementById("scPopOpenSide");
    const popFollowInput = shadow.getElementById("scPopFollowInput");
    const popFollowSend = shadow.getElementById("scPopFollowSend");

    function syncVisibility() {
      const showDot = enabled && !dotDismissed;
      dotWrap.classList.toggle("hidden", !showDot);
      if (!enabled) {
        selBar.classList.remove("open");
        dotMenu.classList.remove("open");
      }
    }

    chrome.storage.local.get(["floatingWidgetEnabled"], (stored) => {
      enabled = stored?.floatingWidgetEnabled !== false;
      syncVisibility();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes.floatingWidgetEnabled) {
        enabled = changes.floatingWidgetEnabled.newValue !== false;
        if (enabled) dotDismissed = false;
        syncVisibility();
      }
    });

    function runInlineMuse(mode, customPrompt = "") {
      if (activePort) {
        try {
          activePort.disconnect();
        } catch {}
        activePort = null;
      }
      const ctx = extractPageContext();
      if (lastSelectionText && !ctx.selection) {
        ctx.selection = lastSelectionText;
      }
      const titles = {
        explain: "💡 شرح المحدد",
        translate_ar: "🌐 الترجمة للعربية",
        rewrite: "✍️ إعادة الصياغة",
        summarize: "✨ تلخيص الصفحة",
        key_points: "🎯 أهم النقاط",
        extract: "🧩 استخراج البيانات",
        ask: "💬 SmartCore Muse",
      };
      popTitle.textContent = titles[mode] || "SmartCore Muse";
      popBody.textContent = "... جاري التحليل محليًا عبر SmartCore";
      popover.classList.add("open");
      selBar.classList.remove("open");
      dotMenu.classList.remove("open");

      const port = chrome.runtime.connect({ name: "inline_companion" });
      activePort = port;
      let fullText = "";

      port.onMessage.addListener((ev) => {
        if (ev.type === "model") {
          popModel.textContent = ev.model || "auto";
        } else if (ev.type === "meta" && ev.model_used) {
          popModel.textContent = ev.model_used;
        } else if (ev.type === "delta" && typeof ev.content === "string") {
          fullText += ev.content;
          popBody.textContent = fullText;
        } else if (ev.type === "replace" && typeof ev.content === "string") {
          fullText = ev.content;
          popBody.textContent = fullText;
        } else if (ev.type === "done") {
          if (ev.content) popBody.textContent = ev.content;
          if (ev.conversation_id) inlineConversationId = ev.conversation_id;
        } else if (ev.type === "error") {
          popBody.textContent = `⚠ ${ev.message}`;
        }
      });

      port.postMessage({
        type: "start_companion",
        mode,
        prompt: customPrompt,
        page_title: ctx.title,
        page_url: ctx.url,
        selection: ctx.selection,
        page_text: ctx.page_text,
        conversation_id: inlineConversationId,
      });
    }

    function openInSidePanel(mode, autoRun) {
      const ctx = extractPageContext();
      if (lastSelectionText && !ctx.selection) ctx.selection = lastSelectionText;
      selBar.classList.remove("open");
      dotMenu.classList.remove("open");
      chrome.runtime.sendMessage({
        type: "open_companion_action",
        action: {
          mode,
          selection: ctx.selection,
          page_title: ctx.title,
          page_url: ctx.url,
          page_text: ctx.page_text,
          auto_run: autoRun,
        },
      });
    }

    selBar.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mode = btn.getAttribute("data-mode") || "explain";
        if (mode === "ask") {
          openInSidePanel("ask", false);
        } else {
          runInlineMuse(mode);
        }
      });
    });

    dotBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dotMenu.classList.toggle("open");
    });

    dotDismiss.addEventListener("click", (e) => {
      e.stopPropagation();
      dotDismissed = true;
      dotMenu.classList.remove("open");
      syncVisibility();
    });

    dotMenu.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mode = btn.getAttribute("data-mode") || "summarize";
        if (mode === "open_panel") {
          openInSidePanel("ask", false);
        } else {
          lastSelectionText = "";
          runInlineMuse(mode);
        }
      });
    });

    popClose.addEventListener("click", () => {
      popover.classList.remove("open");
      if (activePort) {
        try {
          activePort.disconnect();
        } catch {}
        activePort = null;
      }
    });

    popCopy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(popBody.textContent || "");
        popCopy.textContent = "تم النسخ ✓";
        setTimeout(() => {
          popCopy.textContent = "نسخ الرد";
        }, 1200);
      } catch {}
    });

    popOpenSide.addEventListener("click", () => {
      popover.classList.remove("open");
      openInSidePanel("ask", false);
    });

    const submitFollowUp = () => {
      const q = (popFollowInput.value || "").trim();
      if (!q) return;
      popFollowInput.value = "";
      runInlineMuse("ask", q);
    };
    popFollowSend.addEventListener("click", submitFollowUp);
    popFollowInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        submitFollowUp();
      }
    });

    let selTimer = null;
    function updateSelectionBar() {
      if (!enabled) return;
      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.isContentEditable)
      ) {
        selBar.classList.remove("open");
        return;
      }
      const sel = window.getSelection ? window.getSelection() : null;
      const text = sel ? String(sel).trim() : "";
      if (!sel || sel.rangeCount === 0 || text.length < 3) {
        selBar.classList.remove("open");
        return;
      }
      const anchor = sel.anchorNode;
      if (anchor && host.contains(anchor)) return;

      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        selBar.classList.remove("open");
        return;
      }
      lastSelectionText = text.slice(0, 4000);
      const top = Math.max(10, rect.top > 52 ? rect.top - 44 : rect.bottom + 8);
      const left = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - 330));
      selBar.style.top = `${Math.round(top)}px`;
      selBar.style.left = `${Math.round(left)}px`;
      selBar.classList.add("open");
    }

    document.addEventListener("mouseup", () => {
      clearTimeout(selTimer);
      selTimer = setTimeout(updateSelectionBar, 80);
    });
    document.addEventListener("keyup", () => {
      clearTimeout(selTimer);
      selTimer = setTimeout(updateSelectionBar, 120);
    });
    document.addEventListener("mousedown", (ev) => {
      if (!host.contains(ev.target)) {
        dotMenu.classList.remove("open");
      }
    });
  }

  initFloatingMuseCompanion();

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === "get_page_context") {
      sendResponse(extractPageContext());
      return false;
    }

    if (message.type === "bridge_run_prompt") {
      void runBridgePrompt(message);
      sendResponse({ started: true });
      return false;
    }

    return false;
  });
})();
