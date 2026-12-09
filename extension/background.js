const DEFAULT_SETTINGS = {
  studioUrl: "http://127.0.0.1:4010",
  pairingToken: "",
  lang: "ar",
  saveToChat: true,
  attachedTabs: {}, // { [tabId]: { enabled: true, adapterId?: string } }
};

let ws = null;
let wsConnected = false;
let wsError = "";
let reconnectTimer = null;
let pingTimer = null;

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
    }
  };

  ws.onclose = (ev) => {
    wsConnected = false;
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

chrome.runtime.onInstalled.addListener(async () => {
  if (chrome.sidePanel?.setPanelBehavior) {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "smartcore-ask-selection",
      title: "Ask SmartCore Companion",
      contexts: ["selection", "page"],
    });
  });
  await connectWebSocket();
});

chrome.runtime.onStartup.addListener(() => {
  void connectWebSocket();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "smartcore-ask-selection" || !tab?.id) return;
  await chrome.storage.local.set({
    pendingCompanionSelection: info.selectionText || "",
    pendingCompanionTrigger: Date.now(),
  });
  if (chrome.sidePanel?.open) {
    await chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  }
});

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

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (
    message.type === "prompt_delta" ||
    message.type === "prompt_replace" ||
    message.type === "prompt_done" ||
    message.type === "prompt_needs_human" ||
    message.type === "prompt_error"
  ) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    } else {
      void connectWebSocket().then(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(message));
        }
      });
    }
    return false;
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
