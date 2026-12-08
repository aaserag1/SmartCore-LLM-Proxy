(() => {
  const CHALLENGE_PHRASES = [
    "verify you are human",
    "verify that you are human",
    "just a moment",
    "checking your browser before accessing",
    "human verification",
    "complete the security check",
    "confirm you're not a robot",
    "i am not a robot",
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
          if (isVisible(el)) return el;
        }
      } catch {}
    }
    return null;
  }

  function readResponses(selectors) {
    for (const sel of selectors || []) {
      try {
        const nodes = Array.from(document.querySelectorAll(sel));
        const texts = nodes
          .map((el) => (el.innerText || el.textContent || "").trim())
          .filter(Boolean);
        if (texts.length > 0) return texts;
      } catch {}
    }
    return [];
  }

  function setNativeInputValue(el, value) {
    el.focus();
    if (el.isContentEditable) {
      el.textContent = value;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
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
    await new Promise((r) => setTimeout(r, 150));

    const sendBtn = queryFirstVisible(adapter?.send_selectors || []);
    if (sendBtn && !sendBtn.disabled) {
      sendBtn.click();
    } else if (adapter?.submit_on_enter !== false) {
      triggerEnter(inputEl);
    } else {
      send({ type: "prompt_error", message: "Could not click Send button on this tab." });
      return;
    }

    let emitted = "";
    let stableTicks = 0;
    const startedAt = Date.now();
    const maxWaitMs = 120000;

    const timer = setInterval(() => {
      if (Date.now() - startedAt > maxWaitMs) {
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
      } else if (responses.length > 0 && responses[responses.length - 1] !== baselineLast) {
        latest = responses[responses.length - 1];
      }

      const generating = Boolean(queryFirstVisible(adapter?.stop_selectors || []));
      if (latest && latest !== emitted) {
        const delta = latest.startsWith(emitted) ? latest.slice(emitted.length) : latest;
        emitted = latest;
        stableTicks = 0;
        if (delta) {
          send({ type: "prompt_delta", content: delta });
        }
      } else if (emitted && !generating) {
        stableTicks += 1;
        if (stableTicks >= 5) {
          clearInterval(timer);
          send({ type: "prompt_done", content: emitted });
        }
      }
    }, 250);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === "get_page_context") {
      const selection = window.getSelection ? String(window.getSelection()).trim() : "";
      const text = ((document.body && document.body.innerText) || "").replace(/\s+/g, " ").trim().slice(0, 8000);
      sendResponse({
        title: document.title || "",
        url: window.location.href,
        selection: selection.slice(0, 4000),
        page_text: text,
      });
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
