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
let wsOutbox = [];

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

async function sendTabSnapshot() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const tabs = await collectAttachedTabsPayload();
  ws.send(JSON.stringify({ type: "register_tabs", tabs }));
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

  ws.onopen = async () => {
    wsConnected = true;
    wsError = "";
    broadcastBridgeState();
    await sendTabSnapshot();
    if (wsOutbox.length > 0) {
      const pending = wsOutbox.splice(0, wsOutbox.length);
      for (const payload of pending) {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(payload));
        }
      }
    }
    pingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping" }));
      }
    }, 20000);
  };

  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.type === "prompt_request") {
      await forwardPromptToTab(msg);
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

  ws.onclose = (ev) => {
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

  ws.onerror = () => {
    wsError = "Cannot reach SmartCore Studio WebSocket.";
  };
}

async function forwardPromptToTab(req) {
  const tabId = Number(req.tab_id);
  if (!Number.isFinite(tabId)) {
    ws?.send(
      JSON.stringify({
        type: "prompt_error",
        request_id: req.request_id,
        message: "Invalid target browser tab ID.",
      })
    );
    return;
  }

  try {
    await chrome.tabs.sendMessage(tabId, {
      type: "bridge_run_prompt",
      request_id: req.request_id,
      adapter: req.adapter,
      prompt: req.prompt,
    });
  } catch (err) {
    // Inject content script on demand if tab was open before extension reload
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["bridge_content.js"],
      });
      await chrome.tabs.sendMessage(tabId, {
        type: "bridge_run_prompt",
        request_id: req.request_id,
        adapter: req.adapter,
        prompt: req.prompt,
      });
    } catch (innerErr) {
      ws?.send(
        JSON.stringify({
          type: "prompt_error",
          request_id: req.request_id,
          message: `Cannot reach tab ${tabId}: ${innerErr?.message || err?.message}`,
        })
      );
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
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    } else {
      if (wsOutbox.length < 100) {
        wsOutbox.push(message);
      }
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        void connectWebSocket();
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
