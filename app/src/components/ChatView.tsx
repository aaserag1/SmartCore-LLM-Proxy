import { useEffect, useRef, useState } from "react";
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  FileCode2,
  Folder,
  FolderOpen,
  Globe,
  KeyRound,
  MessageSquarePlus,
  Menu,
  Monitor,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  User,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { api, getApiBase } from "../api";
import type {
  ChatMessage,
  ConversationDetail,
  ConversationSummary,
  KeyInventoryResponse,
  WorkspaceAction,
  WorkspaceFileReadResponse,
  WorkspaceRecentFolder,
  WorkspaceTreeResponse,
} from "../types";
import { Button } from "./ui";

interface ChatViewProps {
  t: Record<string, string>;
  models: string[];
  keyInventory: KeyInventoryResponse | null;
  activeWorkspace: WorkspaceTreeResponse | null;
  recentWorkspaces: WorkspaceRecentFolder[];
  onAttachWorkspace: (path: string) => Promise<void>;
  onClearWorkspace: () => void;
  onStatsRefresh: () => void;
}

export function ChatView({
  t,
  models,
  keyInventory,
  activeWorkspace,
  recentWorkspaces,
  onAttachWorkspace,
  onClearWorkspace,
  onStatsRefresh,
}: ChatViewProps) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conversationQuery, setConversationQuery] = useState("");
  const [activeChat, setActiveChat] = useState<ConversationDetail | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>(models[0] || "smart-core");
  const [preferredProvider, setPreferredProvider] = useState<string>("");
  const [preferredKeyIndex, setPreferredKeyIndex] = useState<number | null>(null);
  const [useBrowser, setUseBrowser] = useState(false);
  const [useComputer, setUseComputer] = useState(false);
  const [allowMutations, setAllowMutations] = useState(true);
  const [showExplorer, setShowExplorer] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showPathModal, setShowPathModal] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const [previewFile, setPreviewFile] = useState<WorkspaceFileReadResponse | null>(null);
  const [actionsMap, setActionsMap] = useState<Record<string, WorkspaceAction>>({});
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [streamingTrace, setStreamingTrace] = useState<Array<{ step: number; tool: string; summary: string }>>([]);
  const [streamingPending, setStreamingPending] = useState<WorkspaceAction[]>([]);
  const [streamMeta, setStreamMeta] = useState<Record<string, unknown> | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadActions = async (convId?: string) => {
    if (!convId) return;
    try {
      const [wsRes, pcRes] = await Promise.all([
        api.listWorkspaceActions(convId).catch(() => ({ actions: [] })),
        api.listComputerActions(convId).catch(() => ({ actions: [] })),
      ]);
      const next: Record<string, WorkspaceAction> = {};
      for (const act of [...wsRes.actions, ...pcRes.actions]) {
        next[act.id] = act;
      }
      setActionsMap(next);
    } catch {
      // ignore
    }
  };

  const loadList = async () => {
    try {
      const res = await api.listChats();
      setConversations(res.conversations);
      if (!activeChat && res.conversations.length > 0) {
        const detail = await api.getChat(res.conversations[0].id);
        setActiveChat(detail);
        const bridgeList = models.filter((m) => m.startsWith("bridge/"));
        const hasKeys = (keyInventory?.providers ?? []).some((p) => p.configured);
        if (!hasKeys && bridgeList.length > 0) {
          setSelectedModel(bridgeList[0]);
        } else {
          setSelectedModel(detail.model || models[0] || "smart-core");
        }
        void loadActions(detail.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t.failedToSend);
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeChat?.messages.length, streamingText, streamingTrace.length]);

  useEffect(() => {
    if (!showPathModal && !previewFile) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowPathModal(false);
        setPreviewFile(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showPathModal, previewFile]);

  const handleCreateChat = async () => {
    if (sending) return;
    setError(null);
    try {
      const created = await api.createChat(t.newChat, selectedModel);
      const detail = await api.getChat(created.id);
      setConversations((prev) => [created, ...prev]);
      setActiveChat(detail);
      setActionsMap({});
    } catch (err) {
      setError(err instanceof Error ? err.message : t.failedToSend);
    }
  };

  const handleSelectChat = async (id: string) => {
    if (sending) return;
    setError(null);
    setHistoryOpen(false);
    try {
      const detail = await api.getChat(id);
      setActiveChat(detail);
      if (detail.model) setSelectedModel(detail.model);
      void loadActions(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.failedToSend);
    }
  };

  const handleDeleteChat = async (id: string) => {
    if (sending) return;
    setError(null);
    try {
      await api.deleteChat(id);
      const remaining = conversations.filter((c) => c.id !== id);
      setConversations(remaining);
      if (activeChat?.id === id) {
        if (remaining.length > 0) {
          const nextDetail = await api.getChat(remaining[0].id);
          setActiveChat(nextDetail);
          void loadActions(nextDetail.id);
        } else {
          setActiveChat(null);
          setActionsMap({});
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t.failedToSend);
    }
  };

  const handlePickFolder = async () => {
    setError(null);
    if (window.smartcoreDesktop?.selectFolder) {
      const picked = await window.smartcoreDesktop.selectFolder();
      if (picked) {
        try {
          await onAttachWorkspace(picked);
          setShowExplorer(true);
        } catch (err) {
          setError(err instanceof Error ? err.message : t.couldNotOpenFolder);
        }
      }
      return;
    }
    setManualPath(activeWorkspace?.root || recentWorkspaces[0]?.path || "");
    setShowPathModal(true);
  };

  const handleAttachManual = async (pathToOpen: string) => {
    setError(null);
    try {
      await onAttachWorkspace(pathToOpen);
      setShowPathModal(false);
      setShowExplorer(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.invalidFolderPath);
    }
  };

  const isComputerAction = (actionId: string) => {
    const act = actionsMap[actionId];
    return act?.scope === "computer" || actionId.startsWith("pc_");
  };

  const handleApproveAction = async (actionId: string) => {
    setBusyActionId(actionId);
    setError(null);
    try {
      const updated = isComputerAction(actionId)
        ? await api.approveComputerAction(actionId)
        : await api.approveWorkspaceAction(actionId);
      setActionsMap((prev) => ({ ...prev, [updated.id]: updated }));
      if (activeWorkspace?.root) {
        await onAttachWorkspace(activeWorkspace.root);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t.approveActionFailed);
    } finally {
      setBusyActionId(null);
    }
  };

  const handleRejectAction = async (actionId: string) => {
    setBusyActionId(actionId);
    setError(null);
    try {
      const updated = isComputerAction(actionId)
        ? await api.rejectComputerAction(actionId)
        : await api.rejectWorkspaceAction(actionId);
      setActionsMap((prev) => ({ ...prev, [updated.id]: updated }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t.rejectActionFailed);
    } finally {
      setBusyActionId(null);
    }
  };

  const bridgeModels = models.filter((m) => m.startsWith("bridge/"));
  const apiModels = models.filter((m) => !m.startsWith("bridge/"));
  const configuredProviders =
    keyInventory?.providers.filter((p) => p.configured) ?? [];
  const selectedProviderEntry = configuredProviders.find(
    (p) => p.provider === preferredProvider
  );
  const filteredConversations = conversations.filter((conversation) =>
    conversation.title.toLowerCase().includes(conversationQuery.trim().toLowerCase())
  );

  useEffect(() => {
    if (
      bridgeModels.length > 0 &&
      configuredProviders.length === 0 &&
      !selectedModel.startsWith("bridge/") &&
      !sending
    ) {
      setSelectedModel(bridgeModels[0]);
      setError((prev) => (prev && prev.includes("API keys") ? null : prev));
    }
  }, [bridgeModels.length, configuredProviders.length]);

  const handleSend = async () => {
    const text = input.trim();
    if (!text || sending) return;

    setError(null);
    setSending(true);
    setStreamingText("");
    setStreamingTrace([]);
    setStreamingPending([]);
    setStreamMeta(null);

    try {
      let targetId = activeChat?.id;
      if (!targetId) {
        const created = await api.createChat(t.newChat, selectedModel);
        const detail = await api.getChat(created.id);
        setConversations((prev) => [created, ...prev]);
        setActiveChat(detail);
        targetId = created.id;
      }

      const optimisticUser: ChatMessage = {
        id: `temp-${Date.now()}`,
        conversation_id: targetId,
        role: "user",
        content: text,
        model_requested: selectedModel,
        model_used: "",
        provider: "",
        key_label: "",
        is_fallback: 0,
        latency_ms: 0,
        total_tokens: 0,
        created_at: new Date().toISOString(),
      };
      setInput("");
      setActiveChat((prev) =>
        prev
          ? { ...prev, messages: [...prev.messages, optimisticUser] }
          : prev
      );

      let accumulated = "";
      const controller = new AbortController();
      abortRef.current = controller;
      await api.streamMessage(
        targetId,
        {
          content: text,
          model: selectedModel,
          preferred_provider: preferredProvider || null,
          preferred_key_index: preferredKeyIndex,
          use_browser: useBrowser,
          use_computer: useComputer,
          workspace_root: activeWorkspace?.root || null,
          allow_workspace_mutations: allowMutations,
        },
        (ev) => {
          if (ev.type === "meta") {
            setStreamMeta(ev);
          } else if (ev.type === "tool_log") {
            setStreamingTrace((prev) => [
              ...prev,
              {
                step: Number(ev.step || prev.length + 1),
                tool: String(ev.tool || "tool"),
                summary: String(ev.summary || ""),
              },
            ]);
          } else if (ev.type === "pending_action" && ev.action) {
            const act = ev.action as WorkspaceAction;
            setStreamingPending((prev) => [...prev, act]);
            setActionsMap((prev) => ({ ...prev, [act.id]: act }));
          } else if (ev.type === "delta" && typeof ev.content === "string") {
            accumulated += ev.content;
            setStreamingText(accumulated);
          } else if (ev.type === "replace" && typeof ev.content === "string") {
            accumulated = ev.content;
            setStreamingText(accumulated);
          } else if (ev.type === "error" && typeof ev.message === "string") {
            setError(ev.message);
          }
        },
        controller.signal
      );

      const refreshed = await api.getChat(targetId);
      setActiveChat(refreshed);
      await loadActions(targetId);
      const listRes = await api.listChats();
      setConversations(listRes.conversations);
      onStatsRefresh();
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setError(t.generationStopped);
        if (activeChat?.id) {
          void api.getChat(activeChat.id).then(setActiveChat).catch(() => undefined);
        }
      } else {
        setError(err instanceof Error ? err.message : t.failedToSend);
      }
    } finally {
      abortRef.current = null;
      setStreamingText("");
      setStreamingTrace([]);
      setStreamingPending([]);
      setStreamMeta(null);
      setSending(false);
    }
  };

  return (
    <div className="relative grid h-[calc(100dvh-8rem)] min-h-[540px] grid-cols-1 gap-4 lg:grid-cols-12">
      {historyOpen && (
        <button
          type="button"
          aria-label={t.closeMenu}
          onClick={() => setHistoryOpen(false)}
          className="fixed inset-0 z-40 bg-slate-950/70 backdrop-blur-sm lg:hidden"
        />
      )}
      {/* Conversation rail: docked on desktop, accessible as a drawer on mobile. */}
      <aside
        aria-label={t.chatHistory}
        className={`glass-card flex flex-col gap-3 overflow-hidden rounded-2xl p-3 lg:col-span-3 ${
          historyOpen ? "fixed inset-y-3 start-3 z-50 w-[min(88vw,22rem)]" : "hidden"
        } lg:relative lg:inset-auto lg:z-auto lg:flex lg:w-auto`}
      >
        <Button
          variant="primary"
          className="w-full"
          icon={<MessageSquarePlus className="h-4 w-4" />}
          onClick={() => {
            setHistoryOpen(false);
            void handleCreateChat();
          }}
        >
          {t.newChat}
        </Button>

        {/* Workspace Folder Section */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/75 p-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
              <FolderOpen className="h-3.5 w-3.5" />
              {t.workspaceFolder}
            </span>
            <div className="flex items-center gap-1">
              {activeWorkspace && (
                <button
                  onClick={() => setShowExplorer((v) => !v)}
                  className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800"
                >
                  {showExplorer ? t.hideFiles : t.showFiles}
                </button>
              )}
              <button
                onClick={() => void handlePickFolder()}
                className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/25"
              >
                {activeWorkspace ? t.switchFolder : t.selectFolder}
              </button>
            </div>
          </div>

          {activeWorkspace ? (
            <div className="mt-2 space-y-2">
              <div className="flex items-center justify-between gap-1 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-2 py-1">
                <div className="min-w-0">
                  <div className="truncate font-semibold text-slate-100">{activeWorkspace.name}</div>
                  <div dir="ltr" className="truncate font-mono text-[10px] text-slate-400">
                    {activeWorkspace.root}
                  </div>
                </div>
                <button
                  onClick={onClearWorkspace}
                  title={t.closeFolder}
                  className="text-slate-400 hover:text-rose-300"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  checked={allowMutations}
                  onChange={(e) => setAllowMutations(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span className="truncate">
                  {allowMutations ? t.allowMutationsLabel : t.readOnlyFolderLabel}
                </span>
              </label>

              {showExplorer && (
                <div className="max-h-40 space-y-0.5 overflow-y-auto rounded-lg border border-slate-800/80 bg-slate-950 p-1.5 font-mono text-[11px]">
                  {activeWorkspace.entries.slice(0, 120).map((entry) => (
                    <div
                      key={entry.path}
                      style={{ paddingInlineStart: `${entry.depth * 10 + 4}px` }}
                      className="flex items-center justify-between gap-1 rounded px-1 py-0.5 text-slate-300 hover:bg-slate-800/80"
                    >
                      <button
                        onClick={() => {
                          if (entry.kind === "file") {
                            setInput((prev) =>
                              prev ? `${prev} @${entry.path} ` : `@${entry.path} `
                            );
                          }
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-start"
                        title={entry.kind === "file" ? `${t.insertFile}: @${entry.path}` : entry.path}
                      >
                        {entry.kind === "dir" ? (
                          <Folder className="h-3 w-3 shrink-0 text-amber-300" />
                        ) : (
                          <FileCode2 className="h-3 w-3 shrink-0 text-cyan-300" />
                        )}
                        <span className="truncate">{entry.name}</span>
                      </button>
                      {entry.kind === "file" && (
                        <button
                          onClick={() =>
                            void api
                              .readWorkspaceFile(activeWorkspace.root, entry.path)
                              .then(setPreviewFile)
                              .catch((err) => setError(String(err)))
                          }
                          className="shrink-0 text-[10px] text-slate-500 hover:text-cyan-300"
                        >
                          {t.viewFile}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <p className="mt-1.5 text-[11px] leading-snug text-slate-500">
              {t.noFolderAttached}
            </p>
          )}
        </div>

        {/* Conversations List */}
        <label className="flex h-10 shrink-0 items-center gap-2 rounded-xl border border-white/[0.07] bg-slate-950/45 px-3 text-slate-500 focus-within:border-emerald-300/25">
          <Search className="h-4 w-4 shrink-0" />
          <input
            type="search"
            aria-label={t.chatHistory}
            value={conversationQuery}
            onChange={(event) => setConversationQuery(event.target.value)}
            placeholder={t.chatSearchPlaceholder}
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none"
          />
        </label>
        <div role="list" aria-label={t.chatHistory} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
          {filteredConversations.length === 0 ? (
            <p className="px-3 py-4 text-center text-xs text-slate-500">{t.noConversationsMatch}</p>
          ) : filteredConversations.map((conv) => {
            const active = conv.id === activeChat?.id;
            return (
              <div
                key={conv.id}
                role="listitem"
                className={`group flex items-center justify-between rounded-xl px-3 py-2 text-sm transition ${
                  active
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
                }`}
              >
                <button
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => void handleSelectChat(conv.id)}
                  className="min-w-0 flex-1 truncate text-start"
                >
                  {conv.title}
                </button>
                <button
                  type="button"
                  aria-label={`${t.deleteChat}: ${conv.title}`}
                  onClick={() => void handleDeleteChat(conv.id)}
                  title={t.deleteChat}
                  className="ms-2 rounded-lg p-1 text-slate-500 transition hover:bg-rose-400/10 hover:text-rose-300 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Main conversation canvas */}
      <section className="glass-card flex min-h-0 flex-col overflow-hidden rounded-2xl lg:col-span-9">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-white/[0.07] bg-slate-950/[0.18] px-3 py-3 text-xs sm:px-4 sm:py-3.5">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <button
              type="button"
              aria-label={t.chatHistory}
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen(true)}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/[0.08] bg-white/[0.03] text-slate-300 transition hover:bg-white/[0.07] lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-slate-100">{activeChat?.title || t.newChat}</h2>
              <p className="mt-1 inline-flex max-w-full items-center gap-1.5 truncate rounded-lg border border-white/[0.06] bg-white/[0.025] px-2 py-0.5 text-[10px] font-medium text-slate-400">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${selectedModel.startsWith("bridge/") ? "bg-cyan-300" : "bg-emerald-300"}`} />
                <span className="truncate">{selectedModel}</span>
              </p>
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
            <span className="text-slate-400">{t.modelGroup}:</span>
            <select
              aria-label={t.modelGroup}
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="min-h-9 min-w-0 max-w-[48vw] rounded-xl border border-white/[0.09] bg-slate-950/75 px-3 py-2 text-xs text-slate-100 transition focus:border-emerald-300/40 focus:outline-none focus:ring-2 focus:ring-emerald-300/10 sm:max-w-52"
            >
              {bridgeModels.length > 0 && (
                <optgroup label={`🌐 ${t.bridgeModelsGroup}`}>
                  {bridgeModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label={`🔑 ${t.apiModelsGroup}`}>
                {(apiModels.length > 0 ? apiModels : ["smart-core", "smart-reasoning"]).map(
                  (m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  )
                )}
              </optgroup>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
            <span className="text-slate-400">{t.providerOverride}:</span>
            <select
              aria-label={t.providerOverride}
              value={preferredProvider}
              onChange={(e) => {
                setPreferredProvider(e.target.value);
                setPreferredKeyIndex(null);
              }}
              className="min-h-9 min-w-0 max-w-[48vw] rounded-xl border border-white/[0.09] bg-slate-950/75 px-3 py-2 text-xs text-slate-100 transition focus:border-emerald-300/40 focus:outline-none focus:ring-2 focus:ring-emerald-300/10 sm:max-w-52"
            >
              <option value="">{t.autoFallback}</option>
              <option value="web_bridge">{t.webBridgeProvider}</option>
              {configuredProviders.map((p) => (
                <option key={p.provider} value={p.provider}>
                  {p.label} ({p.key_count})
                </option>
              ))}
            </select>
          </div>

          {selectedProviderEntry && selectedProviderEntry.keys.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="text-slate-400">{t.keySlot}:</span>
              <select
                aria-label={t.keySlot}
                value={preferredKeyIndex ?? ""}
                onChange={(e) =>
                  setPreferredKeyIndex(e.target.value ? Number(e.target.value) : null)
                }
                className="min-h-9 min-w-0 max-w-[48vw] rounded-xl border border-white/[0.09] bg-slate-950/75 px-3 py-2 text-xs text-slate-100 transition focus:border-emerald-300/40 focus:outline-none focus:ring-2 focus:ring-emerald-300/10 sm:max-w-52"
              >
                <option value="">{t.autoKey}</option>
                {selectedProviderEntry.keys.map((k) => (
                  <option key={k.index} value={k.index}>
                    #{k.index} ({k.masked})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="ms-auto flex items-center gap-1.5">
            <button
              type="button"
              aria-pressed={useComputer}
              onClick={() => {
                setUseComputer((v) => !v);
                if (!useComputer) setUseBrowser(false);
              }}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                useComputer
                  ? "border-emerald-300/25 bg-emerald-300/[0.08] text-emerald-200"
                  : "border-white/[0.08] bg-white/[0.025] text-slate-400 hover:bg-white/[0.06] hover:text-slate-200"
              }`}
            >
              <Monitor className="h-3.5 w-3.5" />
              {t.useComputerTool}
            </button>
            <button
              type="button"
              aria-pressed={useBrowser}
              onClick={() => {
                setUseBrowser((v) => !v);
                if (!useBrowser) setUseComputer(false);
              }}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                useBrowser
                  ? "border-cyan-300/25 bg-cyan-300/[0.08] text-cyan-200"
                  : "border-white/[0.08] bg-white/[0.025] text-slate-400 hover:bg-white/[0.06] hover:text-slate-200"
              }`}
            >
              <Globe className="h-3.5 w-3.5" />
              {t.useBrowserTool}
            </button>
          </div>
          </div>
        </div>

        <div role="log" aria-live="polite" aria-relevant="additions" className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 sm:p-5">
          {!activeChat || (activeChat.messages.length === 0 && !streamingText && streamingTrace.length === 0) ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <div className="mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-emerald-400/15 to-cyan-400/10 text-emerald-200 ring-1 ring-emerald-300/15 shadow-lg shadow-emerald-500/[0.06]">
                <Bot className="h-7 w-7" />
              </div>
              <h3 className="text-base font-semibold text-white">{t.emptyChatTitle}</h3>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-400">{t.emptyChatDesc}</p>
              <div className="mt-4 flex max-w-2xl flex-wrap justify-center gap-2">
                {[t.starterExplain, t.starterSummarize, t.starterPlan].map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => setInput(prompt)}
                    className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-start text-[11px] text-slate-300 transition hover:border-emerald-300/20 hover:bg-emerald-300/[0.06] hover:text-emerald-100"
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                    {prompt}
                  </button>
                ))}
              </div>
              <p className="mt-4 rounded-lg border border-cyan-300/10 bg-cyan-300/[0.04] px-3 py-1.5 text-xs text-cyan-200">
                {t.chatToolsHint}
              </p>
            </div>
          ) : (
            <>
              {activeChat.messages.map((msg) => (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  t={t}
                  actionsMap={actionsMap}
                  busyActionId={busyActionId}
                  onApprove={(id) => void handleApproveAction(id)}
                  onReject={(id) => void handleRejectAction(id)}
                  onContinueWithResult={(act) =>
                    setInput(
                      `Action ${act.tool} (${act.status}) result:\n${(act.output || act.error).slice(0, 1200)}\n\nContinue with next step:`
                    )
                  }
                />
              ))}
              {(streamingText || streamingTrace.length > 0 || streamingPending.length > 0) && (
                <MessageBubble
                  message={{
                    id: "streaming",
                    conversation_id: activeChat.id,
                    role: "assistant",
                    content: streamingText || "...",
                    model_requested: selectedModel,
                    model_used: String(streamMeta?.model_used ?? selectedModel),
                    provider: String(streamMeta?.provider ?? ""),
                    key_label: String(streamMeta?.key_label ?? ""),
                    is_fallback: streamMeta?.is_fallback ? 1 : 0,
                    latency_ms: 0,
                    total_tokens: 0,
                    meta: {
                      tool_trace: streamingTrace,
                      pending_actions: streamingPending,
                    },
                    created_at: "",
                  }}
                  t={t}
                  actionsMap={actionsMap}
                  busyActionId={busyActionId}
                  onApprove={(id) => void handleApproveAction(id)}
                  onReject={(id) => void handleRejectAction(id)}
                  onContinueWithResult={(act) =>
                    setInput(
                      `Action ${act.tool} (${act.status}) result:\n${(act.output || act.error).slice(0, 1200)}\n\nContinue with next step:`
                    )
                  }
                />
              )}
            </>
          )}
          <div ref={bottomRef} />
        </div>

        {error && (
          <div className="mx-4 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            <span>{error}</span>
            {bridgeModels.length > 0 && !selectedModel.startsWith("bridge/") && (
              <button
                onClick={() => {
                  setSelectedModel(bridgeModels[0]);
                  setError(null);
                }}
                className="rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-emerald-400"
              >
                {t.useBridgeModel} ({bridgeModels[0]})
              </button>
            )}
          </div>
        )}

        <div className="border-t border-white/[0.07] bg-slate-950/[0.2] p-3 sm:p-4">
          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              aria-label={t.chatPlaceholder}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={
                activeWorkspace
                  ? `${t.chatPlaceholder} (@file in ${activeWorkspace.name})`
                  : t.chatPlaceholder
              }
              className="min-h-12 flex-1 resize-none rounded-2xl border border-white/[0.09] bg-slate-950/75 px-4 py-3 text-sm leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-emerald-300/40 focus:outline-none focus:ring-2 focus:ring-emerald-300/10 disabled:opacity-60"
            />
            {sending ? (
              <Button
                variant="danger"
                icon={<X className="h-4 w-4" />}
                onClick={() => abortRef.current?.abort()}
              >
                {t.stopGeneration}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={!input.trim()}
                icon={<Send className="h-4 w-4" />}
                onClick={() => void handleSend()}
              >
                {t.send}
              </Button>
            )}
          </div>
        </div>
      </section>

      {/* Folder Path Modal (Web Browser Fallback) */}
      {showPathModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-labelledby="workspace-path-dialog-title" className="glass-card w-full max-w-lg space-y-4 rounded-2xl p-5">
            <div className="flex items-center justify-between">
              <h3 id="workspace-path-dialog-title" className="text-sm font-bold text-white">{t.selectFolder}</h3>
              <button
                type="button"
                aria-label={t.closeMenu}
                onClick={() => setShowPathModal(false)}
                className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 transition hover:bg-white/[0.06] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex gap-2">
              <input
                dir="ltr"
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                placeholder={t.workspacePathPlaceholder}
                className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
              <button
                onClick={() => void handleAttachManual(manualPath)}
                className="rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
              >
                {t.open}
              </button>
            </div>
            {recentWorkspaces.length > 0 && (
              <div className="space-y-1.5 text-xs">
                <div className="text-slate-400">{t.recentFolders}</div>
                {recentWorkspaces.map((w) => (
                  <button
                    key={w.path}
                    onClick={() => void handleAttachManual(w.path)}
                    className="flex w-full items-center justify-between rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-start hover:border-emerald-500/40"
                  >
                    <span className="truncate font-medium text-slate-200">{w.name}</span>
                    <span dir="ltr" className="ms-2 truncate font-mono text-[10px] text-slate-500">
                      {w.path}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* File Preview Modal */}
      {previewFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label={previewFile.path} className="glass-card flex max-h-[80vh] w-full max-w-2xl flex-col rounded-2xl p-5">
            <div className="mb-3 flex items-center justify-between">
              <code dir="ltr" className="text-xs font-semibold text-cyan-300">
                {previewFile.path} ({previewFile.total_lines} lines)
              </code>
              <button
                type="button"
                aria-label={t.closeMenu}
                onClick={() => setPreviewFile(null)}
                className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 transition hover:bg-white/[0.06] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre
              dir="ltr"
              className="flex-1 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-slate-200"
            >
              {previewFile.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

function renderSafeContent(content: string) {
  const regex = /!\[([^\]]*)\]\((\/api\/media\/files\/(?:browser|computer|images|videos)\/[A-Za-z0-9_.\-]+)\)/g;
  const parts: Array<{ kind: "text"; text: string } | { kind: "image"; alt: string; url: string }> = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ kind: "text", text: content.slice(lastIndex, match.index) });
    }
    parts.push({ kind: "image", alt: match[1] || "Media", url: match[2] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < content.length) {
    parts.push({ kind: "text", text: content.slice(lastIndex) });
  }
  return parts.map((part, idx) =>
    part.kind === "text" ? (
      <div key={idx} className="whitespace-pre-wrap break-words">
        {part.text}
      </div>
    ) : (
      <img
        key={idx}
        src={`${getApiBase()}${part.url}`}
        alt={part.alt}
        className="my-2 max-h-72 rounded-xl border border-slate-700 object-contain"
      />
    )
  );
}

function MessageBubble({
  message,
  t,
  actionsMap,
  busyActionId,
  onApprove,
  onReject,
  onContinueWithResult,
}: {
  message: ChatMessage;
  t: Record<string, string>;
  actionsMap: Record<string, WorkspaceAction>;
  busyActionId: string | null;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  onContinueWithResult: (act: WorkspaceAction) => void;
}) {
  const isUser = message.role === "user";
  const [copied, setCopied] = useState(false);
  const toolTrace = message.meta?.tool_trace ?? [];
  const rawActions = message.meta?.pending_actions ?? [];

  const copyMessage = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard access can be disabled by the host browser.
    }
  };

  return (
    <div className={`group flex items-start gap-3 ${isUser ? "justify-end" : "justify-start"}`}>
      {!isUser && (
        <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
          <Bot className="h-4 w-4" />
        </div>
      )}
      <div
        className={`max-w-[88%] rounded-2xl border px-4 py-3 text-[13px] leading-relaxed shadow-sm sm:max-w-[82%] sm:text-sm ${
          isUser
            ? "border-emerald-300/15 bg-gradient-to-br from-emerald-400/[0.14] to-cyan-400/[0.05] text-slate-100"
            : "border-white/[0.07] bg-white/[0.035] text-slate-100"
        }`}
      >
        {!isUser && (
          <div className="mb-2.5 flex items-center justify-between gap-3 border-b border-white/[0.06] pb-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-200">
              <Sparkles className="h-3.5 w-3.5" />
              {t.assistantName}
            </span>
            <button
              type="button"
              aria-label={copied ? t.copied : t.copy}
              title={copied ? t.copied : t.copy}
              onClick={() => void copyMessage()}
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[10px] text-slate-500 transition hover:bg-white/[0.06] hover:text-slate-200 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? t.copied : t.copy}</span>
            </button>
          </div>
        )}
        {!isUser && toolTrace.length > 0 && (
          <div className="mb-2.5 space-y-1 rounded-xl border border-slate-700/70 bg-slate-950/70 p-2 text-[11px]">
            {toolTrace.map((tr) => (
              <div key={`${tr.step}-${tr.tool}`} className="flex items-center gap-1.5 text-cyan-300">
                <Wrench className="h-3 w-3 shrink-0" />
                <span>{tr.summary}</span>
              </div>
            ))}
          </div>
        )}

        {renderSafeContent(message.content)}

        {!isUser && rawActions.length > 0 && (
          <div className="mt-3 space-y-2.5">
            {rawActions.map((orig) => {
              const act = actionsMap[orig.id] ?? orig;
              const busy = busyActionId === act.id;
              return (
                <div
                  key={act.id}
                  className="rounded-xl border border-amber-500/30 bg-slate-950/90 p-3 text-xs"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                      {act.tool === "run_command" || act.tool === "run_terminal" ? (
                        <Terminal className="h-3.5 w-3.5" />
                      ) : (
                        <ShieldAlert className="h-3.5 w-3.5" />
                      )}
                      {act.status === "pending" ? t.pendingApprovalTitle : `${act.tool} (${act.status})`}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {act.risk_level === "high" && (
                        <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                          {t.highRiskBadge}
                        </span>
                      )}
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                        {act.tool}
                      </span>
                    </div>
                  </div>

                  <pre
                    dir="ltr"
                    className="max-h-48 overflow-auto rounded-lg border border-slate-800 bg-slate-900/90 p-2.5 font-mono text-[11px] text-slate-200"
                  >
                    {act.preview}
                  </pre>

                  {act.status === "pending" ? (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button
                        onClick={() => onApprove(act.id)}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {t.approveActionBtn}
                      </button>
                      <button
                        onClick={() => onReject(act.id)}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5 text-rose-400" />
                        {t.rejectActionBtn}
                      </button>
                    </div>
                  ) : (
                    <div className="mt-2 space-y-1">
                      <div
                        className={`inline-flex items-center gap-1 font-medium ${
                          act.status === "executed"
                            ? "text-emerald-300"
                            : act.status === "rejected"
                            ? "text-slate-400"
                            : "text-rose-300"
                        }`}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Status: {act.status}
                      </div>
                      {(act.output || act.error) && (
                        <>
                          <pre
                            dir="ltr"
                            className="max-h-36 overflow-auto rounded-lg border border-slate-800 bg-slate-900 p-2 font-mono text-[11px] text-slate-300"
                          >
                            {act.output || act.error}
                          </pre>
                          <button
                            onClick={() => onContinueWithResult(act)}
                            className="mt-1 inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/20"
                          >
                            {t.continueWithResultBtn}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {!isUser && (message.provider || message.model_used) && (
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-700/60 pt-2 text-[11px] text-slate-400">
            <span className="rounded bg-slate-900 px-1.5 py-0.5 text-cyan-300">
              {message.provider}/{message.model_used}
            </span>
            {message.key_label && (
              <span className="rounded bg-slate-900 px-1.5 py-0.5 text-slate-300">
                {message.key_label}
              </span>
            )}
            {message.is_fallback === 1 && (
              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
                {t.fallbackBadge}
              </span>
            )}
            {message.latency_ms > 0 && <span>{message.latency_ms} ms</span>}
            {message.total_tokens > 0 && <span>{message.total_tokens} tok</span>}
          </div>
        )}
      </div>
      {isUser && (
        <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-slate-300">
          <User className="h-4 w-4" />
        </div>
      )}
    </div>
  );
}
