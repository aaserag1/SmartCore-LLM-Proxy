const DEFAULT_SETTINGS = {
  studioUrl: "http://127.0.0.1:4010",
  pairingToken: "",
  lang: "ar",
  saveToChat: true,
  floatingWidgetEnabled: true,
  preferredModel: "",
  attachedTabs: {}, // { [tabId]: { enabled: true, adapterId?: string } }
};

let ws = null;
let wsConnected = false;
let wsError = "";
let reconnectTimer = null;
let wsAuthRejected = false;
let pingTimer = null;
const pendingPrompts = new Map();

const KNOWN_SITE_HOSTS = [
  { id: "deepseek", pattern: "chat.deepseek.com" },
  { id: "gemini", pattern: "gemini.google.com" },
  { id: "chatgpt", pattern: "chatgpt.com" },
  { id: "chatgpt", pattern: "chat.openai.com" },
  { id: "claude", pattern: "claude.ai" },
  { id: "qwen", pattern: "chat.qwen.ai" },
  { id: "huggingchat", pattern: "huggingface.co/chat" },
];

function detectSiteId(url) {
  const lower = (url || "").toLowerCase();
  for (const entry of KNOWN_SITE_HOSTS) {
    if (lower.includes(entry.pattern)) return entry.id;
  }
  return "custom";
}

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  return { ...DEFAULT_SETTINGS, ...stored };
}

async function collectAttachedTabsPayload() {
  const settings = await getSettings();
  const attached = settings.attachedTabs || {};
  const allTabs = await chrome.tabs.query({});
  const result = [];

  for (const tab of allTabs) {
    if (!tab.id || !tab.url || !tab.url.startsWith("http")) continue;
    const key = String(tab.id);
    const meta = attached[key];
    if (!meta) continue;
    const detected = detectSiteId(tab.url);
    const adapterId =
      meta.manualAdapter && meta.adapterId
        ? meta.adapterId
        : detected !== "custom"
        ? detected
        : meta.adapterId || "custom";
    result.push({
      tab_id: key,
      title: tab.title || tab.url,
      url: tab.url,
      adapter_id: adapterId,
      manual_adapter: Boolean(meta.manualAdapter),
      enabled: meta.enabled !== false,
      status: "ready",
    });
  }
  return result;
}

async function sendTabSnapshot(socket = ws) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const tabs = await collectAttachedTabsPayload();
  if (socket === ws && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "register_tabs", tabs, image_attachments: true }));
  }
}

// Background tabs get their timers throttled (as rarely as once per minute),
// which stalls the content script's reply polling and trips the Studio's step
// timeout. While prompts are pending, nudge each tab so its poll loop runs.
const PROMPT_TICK_MS = 1000;
let promptTickTimer = null;

function ensurePromptTicker() {
  if (promptTickTimer || pendingPrompts.size === 0) return;
  promptTickTimer = setInterval(() => {
    if (pendingPrompts.size === 0) {
      clearInterval(promptTickTimer);
      promptTickTimer = null;
      return;
    }
    for (const [requestId, entry] of pendingPrompts) {
      void chrome.tabs
        .sendMessage(entry.tabId, { type: "bridge_tick", request_id: requestId }, { frameId: 0 })
        .catch(() => {});
    }
  }, PROMPT_TICK_MS);
}

function cancelPrompt(requestId, socket) {
  const entry = pendingPrompts.get(requestId);
  if (!entry || entry.socket !== socket) return;
  pendingPrompts.delete(requestId);
  void chrome.tabs.sendMessage(entry.tabId, { type: "bridge_cancel_prompt", request_id: requestId }, { frameId: 0 }).catch(() => {});
}

function cancelSocketPrompts(socket) {
  for (const [requestId, entry] of pendingPrompts) {
    if (entry.socket === socket) cancelPrompt(requestId, socket);
  }
}

function broadcastBridgeState() {
  chrome.runtime
    .sendMessage({
      type: "bridge_ws_state",
      connected: wsConnected,
      error: wsError,
    })
    .catch(() => {});
}

async function connectWebSocket() {
  const settings = await getSettings();
  const token = (settings.pairingToken || "").trim();
  const base = (settings.studioUrl || "http://127.0.0.1:4010").replace(/\/$/, "");
  wsAuthRejected = false;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (ws) {
    try {
      cancelSocketPrompts(ws);
      ws.onclose = null;
      ws.close();
    } catch {}
    ws = null;
  }

  if (!token) {
    wsConnected = false;
    wsError = "Pairing token not configured yet.";
    broadcastBridgeState();
    return;
  }

  const wsUrl = `${base.replace(/^http/, "ws")}/api/bridge/ws?token=${encodeURIComponent(token)}`;
  try {
    ws = new WebSocket(wsUrl);
  } catch (err) {
    wsConnected = false;
    wsError = String(err);
    broadcastBridgeState();
    return;
  }

  const socket = ws;
  socket.onopen = () => {
    if (socket !== ws) return;
    wsConnected = true;
    wsError = "";
    broadcastBridgeState();
    void sendTabSnapshot(socket).catch(() => {});
    pingTimer = setInterval(() => {
      if (socket === ws && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "ping" }));
      }
    }, 20000);
  };

  socket.onmessage = async (event) => {
    if (socket !== ws) return;
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.type === "prompt_request") {
      await forwardPromptToTab(msg, socket);
    } else if (msg.type === "prompt_cancel") {
      cancelPrompt(msg.request_id, socket);
    } else if (msg.type === "set_tab_enabled") {
      // Studio paused/resumed a tab: persist it so later snapshots agree.
      const settings = await getSettings();
      const attached = { ...(settings.attachedTabs || {}) };
      const key = String(msg.tab_id);
      if (attached[key]) {
        attached[key] = { ...attached[key], enabled: msg.enabled !== false };
        await chrome.storage.local.set({ attachedTabs: attached });
      }
    }
  };

  socket.onclose = (ev) => {
    cancelSocketPrompts(socket);
    if (socket !== ws) return;
    wsConnected = false;
    wsAuthRejected = ev.code === 4401;
    if (ev.code === 4401) {
      wsError = "Invalid pairing token (HTTP 4401). Copy token from SmartCore Studio.";
    } else if (!wsError) {
      wsError = "Disconnected from SmartCore Studio. Retrying...";
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    broadcastBridgeState();
    if (ev.code !== 4401) {
      reconnectTimer = setTimeout(() => void connectWebSocket(), 3500);
    }
  };

  socket.onerror = () => {
    if (socket !== ws) return;
    wsError = "Cannot reach SmartCore Studio WebSocket.";
  };
}

async function forwardPromptToTab(req, socket) {
  const tabId = Number(req.tab_id);
  const requestId = req.request_id;
  if (!requestId || pendingPrompts.has(requestId)) return;
  const fail = (message) => {
    if (socket === ws && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "prompt_error", request_id: requestId, message }));
    }
  };
  if (!Number.isInteger(tabId) || tabId <= 0) return fail("Invalid target browser tab ID.");

  const entry = { socket, tabId };
  pendingPrompts.set(requestId, entry);
  ensurePromptTicker();
  const isCurrent = () => pendingPrompts.get(requestId) === entry && socket === ws && socket.readyState === WebSocket.OPEN;
  const payload = {
    type: "bridge_run_prompt",
    request_id: requestId,
    adapter: req.adapter,
    prompt: req.prompt,
    attachment: req.attachment,
    timeout_ms: req.timeout_ms,
    tab_url: req.tab_url,
  };
  try {
    const [settings, tab] = await Promise.all([getSettings(), chrome.tabs.get(tabId)]);
    if (!isCurrent()) return;
    const paired = settings.attachedTabs?.[String(tabId)];
    if (!paired || paired.enabled === false) throw new Error("The browser tab is detached or paused.");
    if (req.tab_url && new URL(tab.url).origin !== new URL(req.tab_url).origin) {
      throw new Error("The browser tab changed sites before the prompt could be sent.");
    }
    let answer;
    try {
      answer = await chrome.tabs.sendMessage(tabId, payload, { frameId: 0 });
    } catch (error) {
      // Only retry when the browser confirms the content script was absent.
      if (!/receiving end does not exist/i.test(String(error?.message || error)) || !isCurrent()) throw error;
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["bridge_content.js"],
      });
      if (!isCurrent()) return;
      answer = await chrome.tabs.sendMessage(tabId, payload, { frameId: 0 });
    }
    if (!answer?.started) throw new Error(answer?.message || "The page did not accept the prompt.");
  } catch (error) {
    if (isCurrent()) {
      pendingPrompts.delete(requestId);
      fail(`Browser tab ${tabId}: ${error?.message || error}`);
    }
  }
}

async function pickCompanionModel(settings, senderTabId) {
  const base = (settings.studioUrl || "http://127.0.0.1:4010").replace(/\/$/, "");
  const avoidId = senderTabId ? `bridge/ext:${senderTabId}` : "";
  if (settings.preferredModel && settings.preferredModel !== avoidId) {
    return settings.preferredModel;
  }
  try {
    const res = await fetch(`${base}/api/health`);
    if (res.ok) {
      const data = await res.json();
      const models = Array.isArray(data.models) ? data.models : [];
      const bridgeList = models.filter((m) => m.startsWith("bridge/") && m !== avoidId);
      if (bridgeList.length > 0) return bridgeList[0];
      const apiList = models.filter((m) => !m.startsWith("bridge/"));
      if (apiList.length > 0) return apiList[0];
    }
  } catch {}
  return "smart-core";
}

function registerContextMenus() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "smartcore-root",
      title: "SmartCore Muse",
      contexts: ["selection", "page"],
    });
    chrome.contextMenus.create({
      id: "smartcore-explain-selection",
      parentId: "smartcore-root",
      title: "شرح النص المحدد (Explain)",
      contexts: ["selection"],
    });
    chrome.contextMenus.create({
      id: "smartcore-translate-ar",
      parentId: "smartcore-root",
      title: "ترجمة للعربية (Translate AR)",
      contexts: ["selection", "page"],
    });
    chrome.contextMenus.create({
      id: "smartcore-summarize-page",
      parentId: "smartcore-root",
      title: "تلخيص الصفحة (Summarize)",
      contexts: ["page"],
    });
    chrome.contextMenus.create({
      id: "smartcore-ask-selection",
      parentId: "smartcore-root",
      title: "فتح في المساعد الجانبي",
      contexts: ["selection", "page"],
    });
  });
}

// MV3 service workers are suspended after ~30s idle and lose their setTimeout
// retries, so (re)connect on every worker start and keep a chrome.alarms
// heartbeat that survives suspension and wakes the worker to retry.
const RECONNECT_ALARM = "smartcore-bridge-reconnect";

function ensureBridgeConnection() {
  if (wsAuthRejected) return; // wait for the user to fix the token (reconnect_bridge)
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  void connectWebSocket();
}

if (chrome.alarms) {
  chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === RECONNECT_ALARM) ensureBridgeConnection();
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  if (chrome.sidePanel?.setPanelBehavior) {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
  registerContextMenus();
  ensureBridgeConnection();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenus();
  ensureBridgeConnection();
});

ensureBridgeConnection();

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab?.id) return;
    const modeMap = {
      "smartcore-explain-selection": "explain",
      "smartcore-translate-ar": "translate_ar",
      "smartcore-summarize-page": "summarize",
      "smartcore-ask-selection": "ask",
    };
    const mode = modeMap[info.menuItemId];
    if (!mode) return;

    if (chrome.sidePanel?.open) {
      chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
    }

    const actionPayload = {
      mode,
      selection: info.selectionText || "",
      page_title: tab.title || "",
      page_url: tab.url || "",
      auto_run: mode !== "ask",
      timestamp: Date.now(),
    };
    void chrome.storage.local.set({ pendingCompanionAction: actionPayload }).then(() => {
      chrome.runtime.sendMessage({ type: "companion_trigger_action", action: actionPayload }).catch(() => {});
    });
  });
}

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (!changeInfo.url && !changeInfo.title && changeInfo.status !== "complete") return;
  const settings = await getSettings();
  if (settings.attachedTabs?.[String(tabId)]) {
    await sendTabSnapshot();
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const settings = await getSettings();
  const attached = { ...(settings.attachedTabs || {}) };
  if (attached[String(tabId)]) {
    delete attached[String(tabId)];
    await chrome.storage.local.set({ attachedTabs: attached });
    await sendTabSnapshot();
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "inline_companion") return;
  let aborted = false;
  const controller = new AbortController();
  port.onDisconnect.addListener(() => {
    aborted = true;
    controller.abort();
  });

  port.onMessage.addListener(async (msg) => {
    if (msg?.type !== "start_companion") return;
    const settings = await getSettings();
    const base = (settings.studioUrl || "http://127.0.0.1:4010").replace(/\/$/, "");
    const model = msg.model || (await pickCompanionModel(settings, port.sender?.tab?.id));
    port.postMessage({ type: "model", model });

    try {
      const res = await fetch(`${base}/api/bridge/companion`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-SmartCore-Bridge-Token": settings.pairingToken || "",
        },
        body: JSON.stringify({
          mode: msg.mode || "ask",
          prompt: msg.prompt || "",
          page_title: msg.page_title || "",
          page_url: msg.page_url || "",
          selection: msg.selection || "",
          page_text: msg.page_text || "",
          model,
          conversation_id: msg.conversation_id || null,
          save_to_chat: Boolean(settings.saveToChat),
          stream: true,
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        const errJson = await res.json().catch(() => ({ detail: res.statusText }));
        throw new Error(errJson.detail || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (!aborted) {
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
            if (!aborted) port.postMessage(ev);
          } catch {}
        }
      }
    } catch (err) {
      if (!aborted) {
        port.postMessage({
          type: "error",
          message:
            err?.name === "AbortError"
              ? "Stopped."
              : `${err?.message || err} (تأكد من تشغيل SmartCore Studio أو ربط التوكن)`,
        });
      }
    }
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    message.type === "prompt_delta" ||
    message.type === "prompt_progress" ||
    message.type === "prompt_replace" ||
    message.type === "prompt_done" ||
    message.type === "prompt_needs_human" ||
    message.type === "prompt_error"
  ) {
    const entry = pendingPrompts.get(message.request_id);
    if (entry && sender.tab?.id === entry.tabId && sender.frameId === 0 && entry.socket === ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
      if (["prompt_done", "prompt_needs_human", "prompt_error"].includes(message.type)) {
        pendingPrompts.delete(message.request_id);
      }
    }
    return false;
  }

  if (message.type === "open_companion_action") {
    const tabId = sender?.tab?.id;
    let openPromise = Promise.resolve(false);
    if (tabId && chrome.sidePanel?.open) {
      openPromise = chrome.sidePanel
        .open({ tabId })
        .then(() => true)
        .catch(() => false);
    }
    const actionPayload = {
      ...(message.action || {}),
      timestamp: Date.now(),
    };
    chrome.storage.local.set({ pendingCompanionAction: actionPayload }).then(async () => {
      const opened = await openPromise;
      chrome.runtime.sendMessage({ type: "companion_trigger_action", action: actionPayload }).catch(() => {});
      sendResponse({ ok: true, panelOpened: opened });
    });
    return true;
  }

  if (message.type === "get_bridge_status") {
    collectAttachedTabsPayload().then((attached) => {
      sendResponse({
        connected: wsConnected,
        error: wsError,
        attachedTabs: attached,
      });
    });
    return true;
  }

  if (message.type === "reconnect_bridge") {
    connectWebSocket().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "set_tab_attached") {
    getSettings().then(async (settings) => {
      const attached = { ...(settings.attachedTabs || {}) };
      const key = String(message.tabId);
      if (message.attached) {
        attached[key] = {
          enabled: message.enabled !== false,
          adapterId: message.adapterId || undefined,
          manualAdapter: Boolean(message.manualAdapter),
        };
      } else {
        delete attached[key];
      }
      await chrome.storage.local.set({ attachedTabs: attached });
      await sendTabSnapshot();
      sendResponse({ ok: true, attachedTabs: await collectAttachedTabsPayload() });
    });
    return true;
  }

  return false;
});
