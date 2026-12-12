import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  FileCode2,
  Folder,
  FolderOpen,
  Globe,
  Monitor,
  PanelLeft,
  PanelLeftClose,
  PlugZap,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquarePen,
  Terminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  ChatMessage,
  ConversationDetail,
  ConversationSummary,
  KeyInventoryResponse,
  McpServerStatus,
  SkillMode,
  SkillSummary,
  WorkspaceAction,
  WorkspaceFileReadResponse,
  WorkspaceRecentFolder,
  WorkspaceTreeResponse,
} from "../types";
import { Markdown } from "./Markdown";
import { modeLabel, skillDescription, skillTitle } from "./SkillsView";
import { Badge, Button, IconButton } from "./ui";

interface ChatViewProps {
  t: Record<string, string>;
  initialConversationId?: string | null;
  workspacePickerRequest?: number;
  initialInput?: string;
  models: string[];
  keyInventory: KeyInventoryResponse | null;
  activeWorkspace: WorkspaceTreeResponse | null;
  recentWorkspaces: WorkspaceRecentFolder[];
  onAttachWorkspace: (path: string) => Promise<void>;
  onClearWorkspace: () => void;
  onStatsRefresh: () => void;
  onManageMcp?: () => void;
}

const selectClass =
  "h-8 min-w-0 appearance-none rounded-lg border border-line bg-surface-2 pe-7 ps-2.5 text-xs text-fg transition-colors hover:border-line-strong focus:border-line-strong focus:outline-none";

function isNearBottom(pane: HTMLDivElement): boolean {
  return pane.scrollHeight - pane.scrollTop - pane.clientHeight < 80;
}

export function ChatView({
  t,
  initialConversationId,
  workspacePickerRequest = 0,
  initialInput,
  models,
  keyInventory,
  activeWorkspace,
  recentWorkspaces,
  onAttachWorkspace,
  onClearWorkspace,
  onStatsRefresh,
  onManageMcp,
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
  const [showExplorer, setShowExplorer] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [desktopHistoryOpen, setDesktopHistoryOpen] = useState(true);
  const [routingOpen, setRoutingOpen] = useState(false);
  const [showPathModal, setShowPathModal] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const [previewFile, setPreviewFile] = useState<WorkspaceFileReadResponse | null>(null);
  const [actionsMap, setActionsMap] = useState<Record<string, WorkspaceAction>>({});
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  // Live stdout/stderr of approved shell commands while they run, keyed by action id.
  const [liveOutput, setLiveOutput] = useState<Record<string, string>>({});
  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});
  const [input, setInput] = useState(initialInput ?? "");
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  // MCP servers whose tools this chat may use (remembered across sessions).
  const [mcpServers, setMcpServers] = useState<McpServerStatus[]>([]);
  const [selectedMcp, setSelectedMcp] = useState<string[]>(loadMcpSelection);
  const [mcpMenuOpen, setMcpMenuOpen] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [streamingTrace, setStreamingTrace] = useState<Array<{ step: number; tool: string; summary: string }>>([]);
  const [streamingPending, setStreamingPending] = useState<WorkspaceAction[]>([]);
  const [streamMeta, setStreamMeta] = useState<Record<string, unknown> | null>(null);
  const [sending, setSending] = useState(false);
  const [openingChat, setOpeningChat] = useState(initialConversationId !== null);
  const [error, setError] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const selectionRef = useRef(0);
  const turnInFlight = useRef(false);
  const approvalInFlight = useRef(false);

  const loadActions = async (convId?: string) => {
    if (!convId) return;
    const selection = selectionRef.current;
    try {
      const [wsRes, pcRes, mcpRes] = await Promise.all([
        api.listWorkspaceActions(convId).catch(() => ({ actions: [] })),
        api.listComputerActions(convId).catch(() => ({ actions: [] })),
        api.listMcpActions(convId).catch(() => ({ actions: [] })),
      ]);
      const next: Record<string, WorkspaceAction> = {};
      for (const act of [...wsRes.actions, ...pcRes.actions, ...mcpRes.actions]) {
        next[act.id] = act;
      }
      if (selectionRef.current === selection) setActionsMap(next);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    let active = true;
    const selection = selectionRef.current;
    const loadInitialChat = async () => {
      try {
        const { conversations: list } = await api.listChats();
        if (!active) return;
        setConversations((current) => [...current.filter((chat) => !list.some((item) => item.id === chat.id)), ...list]);
        if (initialConversationId === null || selectionRef.current !== selection) return;
        const conversationId = initialConversationId ?? list[0]?.id;
        if (!conversationId) return;
        const detail = await api.getChat(conversationId);
        if (!active || selectionRef.current !== selection) return;
        setActiveChat(detail);
        const bridgeModel = models.find((model) => model.startsWith("bridge/"));
        const hasKeys = keyInventory?.providers.some((provider) => provider.configured);
        setSelectedModel(!hasKeys && bridgeModel && !initialConversationId
          ? bridgeModel
          : detail.model || models[0] || "smart-core");
        void loadActions(detail.id);
      } catch (err) {
        if (active && selectionRef.current === selection) {
          setError(err instanceof Error ? err.message : t.failedToSend);
        }
      } finally {
        if (active && selectionRef.current === selection) setOpeningChat(false);
      }
    };
    void loadInitialChat();
    if (initialConversationId === null && !workspacePickerRequest) textareaRef.current?.focus();
    return () => {
      active = false;
      selectionRef.current += 1;
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (workspacePickerRequest) setShowPathModal(true);
  }, [workspacePickerRequest]);

  // Skills for the "/" command menu (project skills depend on the attached folder).
  useEffect(() => {
    let active = true;
    api
      .listSkills(activeWorkspace?.root ?? null)
      .then((res) => {
        if (active) setSkills(res.skills.filter((skill) => skill.enabled));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeWorkspace?.root]);

  useEffect(() => {
    let active = true;
    api
      .listMcpServers()
      .then((res) => {
        if (active) setMcpServers(res.servers.filter((server) => !server.disabled && server.trusted));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [mcpMenuOpen]);

  const activeMcp = selectedMcp.filter((name) => mcpServers.some((server) => server.name === name));

  const toggleMcpServer = (name: string) => {
    setSelectedMcp((prev) => {
      const next = prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name];
      try {
        localStorage.setItem(MCP_SELECTION_KEY, JSON.stringify(next));
      } catch {
        // storage may be unavailable; the selection still applies to this session
      }
      return next;
    });
  };

  const slashQuery = /^\/([a-z0-9-]*)$/i.exec(input)?.[1]?.toLowerCase() ?? null;
  const slashItems = useMemo(() => {
    if (slashQuery === null) return [];
    const builtins: SlashItem[] = [
      { name: "pc", title: t.chatComputer, description: t.slashPcDesc, hint: "<task>", builtin: true },
      { name: "web", title: t.chatWeb, description: t.slashWebDesc, hint: "<task>", builtin: true },
      { name: "image", title: "Image", description: t.slashImageDesc, hint: "<prompt>", builtin: true },
    ];
    const fromSkills: SlashItem[] = skills.map((skill) => ({
      name: skill.name,
      title: skillTitle(skill, t),
      description: skillDescription(skill, t),
      hint: skill.argument_hint,
      mode: skill.mode,
      builtin: false,
    }));
    const all = [...fromSkills, ...builtins];
    const starts = all.filter((item) => item.name.startsWith(slashQuery));
    const contains = all.filter((item) => !item.name.startsWith(slashQuery) && item.name.includes(slashQuery));
    return [...starts, ...contains].slice(0, 12);
  }, [slashQuery, skills, t]);
  const slashOpen = slashItems.length > 0 && !slashDismissed && !sending;

  useEffect(() => {
    setSlashIndex(0);
    if (slashQuery === null) setSlashDismissed(false);
  }, [slashQuery]);

  const pickSlash = (item: SlashItem) => {
    setInput(`/${item.name} `);
    setSlashDismissed(true);
    textareaRef.current?.focus();
  };

  // Follow new output only while the user is already at the bottom, and
  // scroll the message pane itself (never the whole page).
  const scrollToBottom = (smooth = true) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };
  useEffect(() => {
    if (atBottom) scrollToBottom(false);
  }, [activeChat?.messages.length, streamingText, streamingTrace.length, streamingPending.length]);
  useEffect(() => {
    setAtBottom(true);
    requestAnimationFrame(() => scrollToBottom(false));
  }, [activeChat?.id]);

  // Auto-grow the composer up to ~8 lines.
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    const pane = scrollRef.current;
    const previousHeight = pane?.clientHeight;
    const shouldFollow = pane && isNearBottom(pane);
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`;
    if (pane && shouldFollow && pane.clientHeight !== previousHeight) {
      pane.scrollTop = pane.scrollHeight;
    }
  }, [input]);

  useEffect(() => {
    if (!historyOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setHistoryOpen(false);
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [historyOpen]);

  useEffect(() => {
    if (!showPathModal && !previewFile && !routingOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowPathModal(false);
        setPreviewFile(null);
        setRoutingOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showPathModal, previewFile, routingOpen]);

  const handleNewChat = () => {
    if (sending) return;
    selectionRef.current += 1;
    setOpeningChat(false);
    setError(null);
    setActiveChat(null);
    setActionsMap({});
    setInput("");
    setHistoryOpen(false);
    textareaRef.current?.focus();
  };

  const handleSelectChat = async (id: string) => {
    if (sending) return;
    const selection = ++selectionRef.current;
    setError(null);
    setHistoryOpen(false);
    setOpeningChat(true);
    try {
      const detail = await api.getChat(id);
      if (selectionRef.current !== selection) return;
      setActiveChat(detail);
      if (detail.model) setSelectedModel(detail.model);
      void loadActions(id);
    } catch (err) {
      if (selectionRef.current === selection) setError(err instanceof Error ? err.message : t.failedToSend);
    } finally {
      if (selectionRef.current === selection) setOpeningChat(false);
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

  const actionScope = (actionId: string): "workspace" | "computer" | "mcp" => {
    const act = actionsMap[actionId];
    if (act?.scope === "mcp" || actionId.startsWith("mcp_")) return "mcp";
    if (act?.scope === "computer" || actionId.startsWith("pc_")) return "computer";
    return "workspace";
  };

  const handleApproveAction = async (proposed: WorkspaceAction) => {
    if (turnInFlight.current || approvalInFlight.current || activeChat?.id !== proposed.conversation_id) return;
    approvalInFlight.current = true;
    const actionId = proposed.id;
    const selection = selectionRef.current;
    const chatId = activeChat.id;
    const scope = actionScope(actionId);
    const computer = scope === "computer";
    const isShell = proposed.tool === "run_command" || proposed.tool === "run_terminal";
    setBusyActionId(actionId);
    setError(null);
    if (scope === "mcp" || isShell) {
      setActionsMap((prev) => ({ ...prev, [actionId]: { ...proposed, status: "running" } }));
    }

    // Shell commands: show the card as running and stream stdout/stderr into it
    // while the (long-lived) approve request executes the command.
    let stream: { controller: AbortController; finished: Promise<void> } | null = null;
    if (isShell) {
      setLiveOutput((prev) => ({ ...prev, [actionId]: "" }));
      const controller = new AbortController();
      const finished = api
        .streamActionOutput(
          computer ? "computer" : "workspace",
          actionId,
          (ev) => {
            if (ev.type !== "output") return;
            const text = ev.chunks.map((chunk) => chunk.text).join("");
            setLiveOutput((prev) => {
              const next = (prev[actionId] ?? "") + text;
              return {
                ...prev,
                [actionId]: next.length > LIVE_OUTPUT_LIMIT ? next.slice(-LIVE_OUTPUT_LIMIT) : next,
              };
            });
          },
          controller.signal
        )
        .catch(() => undefined);
      stream = { controller, finished };
    }

    let updated: WorkspaceAction | null = null;
    try {
      if (isShell) {
        const approval = await api.approveTerminalAction(chatId, actionId);
        updated = approval.action;
        if (selectionRef.current === selection) {
          const refreshed = await api.getChat(chatId);
          if (selectionRef.current === selection) {
            setActiveChat(refreshed);
            setError(approval.continuation_error || null);
          }
        }
        onStatsRefresh();
      } else {
        updated = scope === "mcp"
          ? await api.approveMcpAction(actionId)
          : computer
          ? await api.approveComputerAction(actionId)
          : await api.approveWorkspaceAction(actionId);
      }
      if (selectionRef.current === selection) {
        const result = updated;
        setActionsMap((prev) => ({ ...prev, [result.id]: result }));
        if (activeWorkspace?.root) {
          void onAttachWorkspace(activeWorkspace.root).catch(() => undefined);
        }
      }
    } catch (err) {
      if (selectionRef.current === selection) {
        setError(err instanceof Error ? err.message : t.approveActionFailed);
        void loadActions(chatId);
      }
    } finally {
      if (stream) {
        // Let the last chunks arrive, then close the output stream.
        await Promise.race([stream.finished, new Promise((resolve) => window.setTimeout(resolve, 1500))]);
        stream.controller.abort();
        setLiveOutput((prev) => omitKey(prev, actionId));
      }
      setStoppingIds((prev) => omitKey(prev, actionId));
      approvalInFlight.current = false;
      setBusyActionId(null);
    }

    // Studio already continued the terminal action before responding.
    if (
      !isShell &&
      updated &&
      (updated.status === "executed" || updated.status === "failed") &&
      selection === selectionRef.current &&
      updated.conversation_id === chatId
    ) {
      await handleSend(updated, true);
    }
  };

  const handleStopAction = async (actionId: string) => {
    if (stoppingIds[actionId]) return;
    setStoppingIds((prev) => ({ ...prev, [actionId]: true }));
    try {
      const scope = actionScope(actionId);
      await (scope === "mcp"
        ? api.cancelMcpAction(actionId)
        : scope === "computer"
        ? api.cancelComputerAction(actionId)
        : api.cancelWorkspaceAction(actionId));
    } catch (err) {
      setStoppingIds((prev) => omitKey(prev, actionId));
      setError(err instanceof Error ? err.message : t.cancelActionFailed);
    }
  };

  const handleRejectAction = async (actionId: string) => {
    if (turnInFlight.current || approvalInFlight.current) return;
    approvalInFlight.current = true;
    setBusyActionId(actionId);
    setError(null);
    try {
      const scope = actionScope(actionId);
      const updated =
        scope === "mcp"
          ? await api.rejectMcpAction(actionId)
          : scope === "computer"
          ? await api.rejectComputerAction(actionId)
          : await api.rejectWorkspaceAction(actionId);
      setActionsMap((prev) => ({ ...prev, [updated.id]: updated }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t.rejectActionFailed);
    } finally {
      approvalInFlight.current = false;
      setBusyActionId(null);
    }
  };

  const bridgeModels = models.filter((m) => m.startsWith("bridge/"));
  const apiModels = models.filter((m) => !m.startsWith("bridge/"));
  const configuredProviders = keyInventory?.providers.filter((p) => p.configured) ?? [];
  const selectedProviderEntry = configuredProviders.find((p) => p.provider === preferredProvider);
  const routingOverridden = Boolean(preferredProvider) || preferredKeyIndex !== null;

  const groupedConversations = useMemo(() => {
    const q = conversationQuery.trim().toLowerCase();
    const list = conversations.filter((c) => c.title.toLowerCase().includes(q));
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const startOfYesterday = new Date(startOfToday.getTime() - 86_400_000);
    const groups: Array<{ label: string; items: ConversationSummary[] }> = [
      { label: t.chatToday, items: [] },
      { label: t.chatYesterday, items: [] },
      { label: t.chatEarlier, items: [] },
    ];
    for (const c of list) {
      const d = new Date(c.updated_at || c.created_at);
      const idx = d >= startOfToday ? 0 : d >= startOfYesterday ? 1 : 2;
      groups[idx].items.push(c);
    }
    return groups.filter((g) => g.items.length > 0);
  }, [conversations, conversationQuery, t]);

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

  const handleSend = async (resume?: WorkspaceAction, autoContinue = false) => {
    const text = resume
      ? autoContinue
        ? `${t.autoContinueLabel} ${resume.tool} (${resume.status})`
        : `${t.continueWithResultBtn} · ${resume.tool}`
      : input.trim();
    if (turnInFlight.current || openingChat || !text) return;
    if (resume ? activeChat?.id !== resume.conversation_id : approvalInFlight.current) return;
    turnInFlight.current = true;

    setError(null);
    setSending(true);
    setAtBottom(true);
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
      if (!resume) setInput("");
      setActiveChat((prev) => (prev ? { ...prev, messages: [...prev.messages, optimisticUser] } : prev));

      let accumulated = "";
      const controller = new AbortController();
      abortRef.current = controller;
      await api.streamMessage(
        targetId,
        {
          content: text,
          resume_action_id: resume?.id,
          model: selectedModel,
          preferred_provider: preferredProvider || null,
          preferred_key_index: preferredKeyIndex,
          use_browser: useBrowser,
          use_computer: useComputer,
          workspace_root: activeWorkspace?.root || null,
          allow_workspace_mutations: allowMutations,
          mcp_servers: activeMcp.length ? activeMcp : undefined,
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
      turnInFlight.current = false;
      abortRef.current = null;
      setStreamingText("");
      setStreamingTrace([]);
      setStreamingPending([]);
      setStreamMeta(null);
      setSending(false);
    }
  };

  const continueWithResult = (act: WorkspaceAction) => {
    void handleSend(act);
  };

  const isEmpty =
    !activeChat || (activeChat.messages.length === 0 && !sending && !streamingText && streamingTrace.length === 0);
  const showStreaming = sending && activeChat;
  const resumedActions = new Set(activeChat?.messages
    .filter((message) => message.role === "assistant" && message.meta?.resumed_action_id)
    .map((message) => message.meta?.resumed_action_id));

  return (
    <div className="relative -mx-4 -my-6 flex h-[calc(100dvh-52px)] min-h-[440px] sm:-mx-6 lg:-mx-8">
      {historyOpen && (
        <button
          type="button"
          aria-label={t.closeMenu}
          onClick={() => setHistoryOpen(false)}
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
        />
      )}

      {/* ── Conversation rail ─────────────────────────────────────────── */}
      <aside
        id="conversation-history"
        aria-label={t.chatHistory}
        className={`w-60 shrink-0 flex-col border-e border-line bg-surface ${
          historyOpen ? "fixed inset-y-0 start-0 z-50 flex w-[min(86vw,18rem)]" : "hidden"
        } lg:relative lg:z-auto ${desktopHistoryOpen ? "lg:flex" : "lg:hidden"}`}
      >
        <div className="space-y-3 p-3.5">
          <div className="flex items-center gap-1.5">
            <Button
              variant="primary"
              className="flex-1 justify-start"
              icon={<SquarePen className="h-4 w-4" />}
              onClick={handleNewChat}
              disabled={sending}
            >
              {t.newChat}
            </Button>
            <IconButton label={t.closeMenu} onClick={() => setHistoryOpen(false)} className="lg:hidden">
              <PanelLeftClose className="h-4 w-4 rtl:-scale-x-100" />
            </IconButton>
            <IconButton label={t.closeMenu} onClick={() => setDesktopHistoryOpen(false)} className="hidden lg:inline-flex">
              <PanelLeftClose className="h-4 w-4 rtl:-scale-x-100" />
            </IconButton>
          </div>
          <label className="flex h-9 items-center gap-2 rounded-lg border border-line bg-canvas px-2.5 text-fg-muted focus-within:border-line-strong">
            <Search className="h-3.5 w-3.5 shrink-0" />
            <input
              type="search"
              aria-label={t.chatSearchPlaceholder}
              value={conversationQuery}
              onChange={(event) => setConversationQuery(event.target.value)}
              placeholder={t.chatSearchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-xs text-fg placeholder:text-fg-subtle focus:outline-none"
            />
          </label>
        </div>

        <nav aria-label={t.chatHistory} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 pb-3">
          {groupedConversations.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-fg-muted">{conversationQuery ? t.noConversationsMatch : t.noRecentChats}</p>
          ) : (
            groupedConversations.map((group) => (
              <section key={group.label}>
                <h3 className="mb-1 px-2.5 text-[11px] font-medium text-fg-subtle">{group.label}</h3>
                <ul className="space-y-px">
                  {group.items.map((conv) => {
                    const active = conv.id === activeChat?.id;
                    return (
                      <li
                        key={conv.id}
                        className={`group relative flex items-center rounded-md transition-colors ${
                          active ? "bg-surface-2 text-fg" : "text-fg-muted hover:bg-surface hover:text-fg"
                        }`}
                      >
                        <button
                          type="button"
                          aria-current={active ? "page" : undefined}
                          onClick={() => void handleSelectChat(conv.id)}
                          className="min-w-0 flex-1 truncate px-2.5 py-1.5 text-start text-[13px]"
                        >
                          {conv.title}
                        </button>
                        <button
                          type="button"
                          aria-label={`${t.deleteChat}: ${conv.title}`}
                          title={t.deleteChat}
                          onClick={() => void handleDeleteChat(conv.id)}
                          className="me-1 grid h-6 w-6 shrink-0 place-items-center rounded text-fg-subtle transition hover:bg-danger/10 hover:text-danger sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </nav>

        {/* Workspace folder */}
        <div className="border-t border-line p-3">
          {activeWorkspace ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <FolderOpen className="h-4 w-4 shrink-0 text-accent" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-fg">{activeWorkspace.name}</div>
                  <div dir="ltr" className="truncate text-start font-mono text-[10px] text-fg-subtle">
                    {activeWorkspace.root}
                  </div>
                </div>
                <IconButton label={t.closeFolder} onClick={onClearWorkspace} className="h-6 w-6">
                  <X className="h-3.5 w-3.5" />
                </IconButton>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-[11px] text-fg-muted">
                <input
                  type="checkbox"
                  checked={allowMutations}
                  onChange={(e) => setAllowMutations(e.target.checked)}
                  className="accent-[var(--color-accent)]"
                />
                <span className="truncate">{allowMutations ? t.allowMutationsLabel : t.readOnlyFolderLabel}</span>
              </label>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowExplorer((v) => !v)}
                  aria-expanded={showExplorer}
                  className="inline-flex flex-1 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-fg-muted hover:bg-surface hover:text-fg"
                >
                  <ChevronDown className={`h-3 w-3 transition-transform ${showExplorer ? "" : "-rotate-90 rtl:rotate-90"}`} />
                  {t.filesLabel}
                  <span className="tabular text-fg-subtle">{activeWorkspace.entries.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handlePickFolder()}
                  className="rounded-md px-1.5 py-1 text-[11px] text-fg-muted hover:bg-surface hover:text-fg"
                >
                  {t.switchFolder}
                </button>
              </div>
              {showExplorer && (
                <div dir="ltr" className="max-h-56 overflow-y-auto rounded-md border border-line bg-surface py-1 font-mono text-[11px]">
                  {activeWorkspace.entries.slice(0, 160).map((entry) => (
                    <div
                      key={entry.path}
                      style={{ paddingLeft: `${entry.depth * 12 + 6}px` }}
                      className="group flex items-center gap-1 pe-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (entry.kind === "file") {
                            setInput((prev) => (prev ? `${prev} @${entry.path} ` : `@${entry.path} `));
                            textareaRef.current?.focus();
                          }
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 py-0.5 text-left"
                        title={entry.kind === "file" ? `${t.insertFile}: @${entry.path}` : entry.path}
                      >
                        {entry.kind === "dir" ? (
                          <Folder className="h-3 w-3 shrink-0 text-fg-subtle" />
                        ) : (
                          <FileCode2 className="h-3 w-3 shrink-0 text-fg-subtle" />
                        )}
                        <span className="truncate">{entry.name}</span>
                      </button>
                      {entry.kind === "file" && (
                        <button
                          type="button"
                          onClick={() =>
                            void api
                              .readWorkspaceFile(activeWorkspace.root, entry.path)
                              .then(setPreviewFile)
                              .catch((err) => setError(String(err)))
                          }
                          className="shrink-0 rounded px-1 text-[10px] text-fg-subtle opacity-0 hover:text-fg group-hover:opacity-100"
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
            <button
              type="button"
              onClick={() => void handlePickFolder()}
              className="flex w-full items-start gap-2.5 rounded-md p-2 text-start hover:bg-surface"
            >
              <FolderOpen className="mt-0.5 h-4 w-4 shrink-0 text-fg-subtle" />
              <span className="min-w-0">
                <span className="block text-[13px] text-fg">{t.selectFolder}</span>
                <span className="mt-0.5 block text-[11px] leading-snug text-fg-subtle">{t.noFolderAttached}</span>
              </span>
            </button>
          )}
        </div>
      </aside>

      {/* ── Conversation ──────────────────────────────────────────────── */}
      <section className="relative flex min-w-0 flex-1 flex-col bg-canvas">
        <header className="flex h-13 shrink-0 items-center gap-1.5 border-b border-line px-2.5 sm:gap-2.5 sm:px-5">
          <IconButton label={t.chatHistory} aria-expanded={historyOpen} aria-controls="conversation-history" onClick={() => setHistoryOpen(true)} className="shrink-0 lg:hidden">
            <PanelLeft className="h-4 w-4 rtl:-scale-x-100" />
          </IconButton>
          {!desktopHistoryOpen && (
            <IconButton label={t.chatHistory} aria-expanded={desktopHistoryOpen} aria-controls="conversation-history" onClick={() => setDesktopHistoryOpen(true)} className="hidden shrink-0 lg:inline-flex">
              <PanelLeft className="h-4 w-4 rtl:-scale-x-100" />
            </IconButton>
          )}
          <IconButton label={t.newChat} onClick={handleNewChat} disabled={sending} className={`shrink-0 ${desktopHistoryOpen ? "lg:hidden" : ""}`}>
            <SquarePen className="h-4 w-4" />
          </IconButton>
          <h2 className="min-w-0 flex-1 truncate text-[14px] font-semibold text-fg"><bdi>{activeChat?.title || t.newChat}</bdi></h2>

          <label className="relative inline-flex items-center">
            <span className="sr-only">{t.modelGroup}</span>
            <select
              aria-label={t.modelGroup}
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className={`${selectClass} max-w-[35vw] font-medium sm:max-w-56`}
            >
              {bridgeModels.length > 0 && (
                <optgroup label={t.bridgeModelsGroup}>
                  {bridgeModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label={t.apiModelsGroup}>
                {(apiModels.length > 0 ? apiModels : ["smart-core", "smart-reasoning"]).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </optgroup>
            </select>
            <ChevronDown className="pointer-events-none absolute end-2 h-3.5 w-3.5 text-fg-subtle" />
          </label>

          <div className="relative">
            <button
              type="button"
              aria-expanded={routingOpen}
              aria-haspopup="dialog"
              onClick={() => setRoutingOpen((v) => !v)}
              title={t.routingTitle}
              className={`relative grid h-8 w-8 place-items-center rounded-lg border transition-colors ${
                routingOpen || routingOverridden
                  ? "border-line-strong bg-surface-2 text-fg"
                  : "border-transparent text-fg-muted hover:border-line hover:bg-surface-2 hover:text-fg"
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" />
              {routingOverridden && <span className="absolute -end-0.5 -top-0.5 h-2 w-2 rounded-full bg-accent ring-2 ring-canvas" />}
            </button>
            {routingOpen && (
              <>
                <button type="button" aria-label={t.closeMenu} className="fixed inset-0 z-30 cursor-default" onClick={() => setRoutingOpen(false)} />
                <div
                  role="dialog"
                  aria-label={t.routingTitle}
                  className="absolute end-0 top-10 z-40 w-72 space-y-3 rounded-xl border border-line-strong bg-surface p-3 shadow-2xl shadow-black/50"
                >
                  <div className="text-xs font-semibold text-fg">{t.routingTitle}</div>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-fg-muted">{t.providerOverride}</span>
                    <span className="relative flex items-center">
                      <select
                        value={preferredProvider}
                        onChange={(e) => {
                          setPreferredProvider(e.target.value);
                          setPreferredKeyIndex(null);
                        }}
                        className={`${selectClass} w-full`}
                      >
                        <option value="">{t.autoFallback}</option>
                        <option value="web_bridge">{t.webBridgeProvider}</option>
                        {configuredProviders.map((p) => (
                          <option key={p.provider} value={p.provider}>
                            {p.label} ({p.key_count})
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="pointer-events-none absolute end-2 h-3.5 w-3.5 text-fg-subtle" />
                    </span>
                  </label>
                  {selectedProviderEntry && selectedProviderEntry.keys.length > 0 && (
                    <label className="block space-y-1">
                      <span className="text-[11px] text-fg-muted">{t.keySlot}</span>
                      <span className="relative flex items-center">
                        <select
                          value={preferredKeyIndex ?? ""}
                          onChange={(e) => setPreferredKeyIndex(e.target.value ? Number(e.target.value) : null)}
                          className={`${selectClass} w-full`}
                        >
                          <option value="">{t.autoKey}</option>
                          {selectedProviderEntry.keys.map((k) => (
                            <option key={k.index} value={k.index}>
                              #{k.index} ({k.masked})
                            </option>
                          ))}
                        </select>
                        <ChevronDown className="pointer-events-none absolute end-2 h-3.5 w-3.5 text-fg-subtle" />
                      </span>
                    </label>
                  )}
                </div>
              </>
            )}
          </div>
        </header>

        {/* Messages */}
        <div
          ref={scrollRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          onScroll={(e) => setAtBottom(isNearBottom(e.currentTarget))}
          className={`min-h-0 overflow-y-auto ${isEmpty && !openingChat ? "mt-auto" : "flex-1"}`}
        >
          {openingChat ? (
            <div role="status" className="px-6 py-10 text-center text-sm text-fg-muted">{t.loadingStudio}</div>
          ) : isEmpty ? (
            <div className="mx-auto max-w-3xl px-4 pb-5 pt-8 sm:px-6 sm:pb-7">
              <div className="chat-welcome-icon mb-4 grid h-11 w-11 place-items-center rounded-2xl text-accent">
                <Sparkles className="h-5 w-5" />
              </div>
              <h3 className="text-[1.85rem] font-semibold leading-tight text-fg sm:text-4xl">{t.chatWelcome}</h3>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-fg-muted">{t.chatWelcomeHint}</p>
              <div className="mt-5 grid gap-2 sm:grid-cols-3">
                {[t.starterExplain, t.starterSummarize, t.starterPlan].map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => {
                      setInput(prompt);
                      textareaRef.current?.focus();
                    }}
                    className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 text-start text-[13px] leading-snug text-fg-muted transition-colors hover:border-line-strong hover:bg-surface-2 hover:text-fg"
                  >
                    <span>{prompt}</span>
                    <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-fg-subtle rtl:rotate-180" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-8 px-4 py-7 sm:px-6 sm:py-9">
              {activeChat?.messages.map((msg) => (
                <Message
                  key={msg.id}
                  message={msg}
                  t={t}
                  actionsMap={actionsMap}
                  actionsDisabled={sending || Boolean(busyActionId)}
                  resumedActions={resumedActions}
                  onApprove={(action) => void handleApproveAction(action)}
                  onReject={(id) => void handleRejectAction(id)}
                  onStop={(id) => void handleStopAction(id)}
                  liveOutput={liveOutput}
                  stoppingIds={stoppingIds}
                  onContinueWithResult={continueWithResult}
                />
              ))}
              {showStreaming && (
                <Message
                  streaming
                  message={{
                    id: "streaming",
                    conversation_id: activeChat.id,
                    role: "assistant",
                    content: streamingText,
                    model_requested: selectedModel,
                    model_used: String(streamMeta?.model_used ?? ""),
                    provider: String(streamMeta?.provider ?? ""),
                    key_label: String(streamMeta?.key_label ?? ""),
                    is_fallback: streamMeta?.is_fallback ? 1 : 0,
                    latency_ms: 0,
                    total_tokens: 0,
                    meta: { tool_trace: streamingTrace, pending_actions: streamingPending },
                    created_at: "",
                  }}
                  t={t}
                  actionsMap={actionsMap}
                  actionsDisabled={sending || Boolean(busyActionId)}
                  resumedActions={resumedActions}
                  onApprove={(action) => void handleApproveAction(action)}
                  onReject={(id) => void handleRejectAction(id)}
                  onStop={(id) => void handleStopAction(id)}
                  liveOutput={liveOutput}
                  stoppingIds={stoppingIds}
                  onContinueWithResult={continueWithResult}
                />
              )}
            </div>
          )}
        </div>

        <div className={`relative shrink-0 px-4 pb-4 sm:px-6 ${isEmpty && !openingChat ? "mb-auto" : "pt-2"}`}>
          {!atBottom && !isEmpty && !openingChat && (
            <button
              type="button"
              onClick={() => {
                setAtBottom(true);
                scrollToBottom();
              }}
              aria-label={t.jumpToLatest}
              title={t.jumpToLatest}
              className="absolute -top-10 left-1/2 z-10 grid h-9 w-9 -translate-x-1/2 place-items-center rounded-full border border-line-strong bg-surface-2 text-fg-muted shadow-lg shadow-black/40 hover:text-fg"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
          )}
          <div className="mx-auto max-w-3xl">
            {error && (
              <div role="alert" className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">
                <span className="min-w-0 break-words">{error}</span>
                <div className="flex items-center gap-1">
                  {bridgeModels.length > 0 && !selectedModel.startsWith("bridge/") && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setSelectedModel(bridgeModels[0]);
                        setError(null);
                      }}
                    >
                      {t.useBridgeModel} ({bridgeModels[0]})
                    </Button>
                  )}
                  <IconButton label={t.closeMenu} onClick={() => setError(null)} className="h-6 w-6 text-danger">
                    <X className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              </div>
            )}

            {slashOpen && (
              <SlashMenu
                t={t}
                items={slashItems}
                activeIndex={Math.min(slashIndex, slashItems.length - 1)}
                onHover={setSlashIndex}
                onPick={pickSlash}
              />
            )}
            <div className="chat-composer rounded-2xl border border-line-strong bg-surface shadow-lg shadow-black/25 transition-colors">
              <textarea
                ref={textareaRef}
                rows={1}
                aria-label={t.chatPlaceholder}
                dir={input.trim() ? "auto" : undefined}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (slashOpen && !e.nativeEvent.isComposing) {
                    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      e.preventDefault();
                      const step = e.key === "ArrowDown" ? 1 : -1;
                      setSlashIndex((i) => (i + step + slashItems.length) % slashItems.length);
                      return;
                    }
                    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                      e.preventDefault();
                      pickSlash(slashItems[Math.min(slashIndex, slashItems.length - 1)]);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setSlashDismissed(true);
                      return;
                    }
                  }
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={activeWorkspace ? `${t.chatPlaceholder}  @file` : t.chatPlaceholder}
                className="block max-h-56 min-h-[60px] w-full resize-none bg-transparent px-4 pb-2 pt-4 text-[15px] leading-relaxed text-fg placeholder:text-fg-muted focus:outline-none"
              />
              <div className="flex items-center gap-1 border-t border-line px-2 py-2 sm:gap-1.5 sm:px-2.5">
                <ToolChip
                  active={Boolean(activeWorkspace)}
                  icon={<FolderOpen className="h-3.5 w-3.5" />}
                  label={activeWorkspace ? activeWorkspace.name : t.workspaceFolder}
                  text={activeWorkspace?.name ?? t.chatProject}
                  onClick={() => void handlePickFolder()}
                />
                <ToolChip
                  active={useComputer}
                  icon={<Monitor className="h-3.5 w-3.5" />}
                  label={t.useComputerTool}
                  text={t.chatComputer}
                  onClick={() => {
                    setUseComputer((v) => !v);
                    if (!useComputer) setUseBrowser(false);
                  }}
                  pressed
                />
                <ToolChip
                  active={useBrowser}
                  icon={<Globe className="h-3.5 w-3.5" />}
                  label={t.useBrowserTool}
                  text={t.chatWeb}
                  onClick={() => {
                    setUseBrowser((v) => !v);
                    if (!useBrowser) setUseComputer(false);
                  }}
                  pressed
                />
                <McpPicker
                  t={t}
                  servers={mcpServers}
                  selected={activeMcp}
                  open={mcpMenuOpen}
                  onOpenChange={setMcpMenuOpen}
                  onToggle={toggleMcpServer}
                  onManage={onManageMcp}
                />
                {sending ? (
                  <button
                    type="button"
                    aria-label={t.stopGeneration}
                    title={t.stopGeneration}
                    onClick={() => abortRef.current?.abort()}
                    className="ms-auto grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-fg text-canvas transition-opacity hover:opacity-85"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={t.send}
                    title={t.send}
                    disabled={!input.trim() || openingChat || Boolean(busyActionId)}
                    onClick={() => void handleSend()}
                    className="ms-auto grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent text-accent-fg transition-colors hover:bg-accent-hover disabled:bg-surface-3 disabled:text-fg-subtle"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
            <p className="mt-2 hidden text-center text-xs text-fg-muted sm:block">{t.composerHint}</p>
          </div>
        </div>
      </section>

      {/* Folder path dialog (browser fallback when there is no native picker) */}
      {showPathModal && (
        <Modal onClose={() => setShowPathModal(false)} labelledBy="workspace-path-dialog-title" t={t}>
          <h3 id="workspace-path-dialog-title" className="mb-4 text-sm font-semibold text-fg">
            {t.selectFolder}
          </h3>
          <div className="flex gap-2">
            <input
              dir="ltr"
              autoFocus
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleAttachManual(manualPath)}
              placeholder={t.workspacePathPlaceholder}
              className="h-9 flex-1 rounded-lg border border-line-strong bg-canvas px-3 font-mono text-xs text-fg placeholder:text-fg-subtle focus:outline-none"
            />
            <Button variant="primary" onClick={() => void handleAttachManual(manualPath)}>
              {t.open}
            </Button>
          </div>
          {recentWorkspaces.length > 0 && (
            <div className="mt-4 space-y-1">
              <div className="mb-1.5 text-[11px] text-fg-subtle">{t.recentFolders}</div>
              {recentWorkspaces.map((w) => (
                <button
                  key={w.path}
                  type="button"
                  onClick={() => void handleAttachManual(w.path)}
                  className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-start hover:bg-surface-2"
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                  <span className="truncate text-[13px] text-fg">{w.name}</span>
                  <span dir="ltr" className="ms-auto truncate font-mono text-[10px] text-fg-subtle">
                    {w.path}
                  </span>
                </button>
              ))}
            </div>
          )}
        </Modal>
      )}

      {previewFile && (
        <Modal onClose={() => setPreviewFile(null)} label={previewFile.path} wide t={t}>
          <div className="mb-3 flex items-center gap-2">
            <FileCode2 className="h-4 w-4 text-fg-subtle" />
            <code dir="ltr" className="truncate text-xs font-medium text-fg">
              {previewFile.path}
            </code>
            <span className="tabular text-[11px] text-fg-subtle">{previewFile.total_lines} lines</span>
          </div>
          <pre dir="ltr" className="max-h-[65vh] overflow-auto rounded-lg border border-line bg-canvas p-3 font-mono text-xs leading-relaxed text-fg-muted">
            {previewFile.content}
          </pre>
        </Modal>
      )}
    </div>
  );
}

/* ====================================================================== */

const MCP_SELECTION_KEY = "smartcore.chat.mcpServers";

function loadMcpSelection(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(MCP_SELECTION_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function McpPicker({
  t,
  servers,
  selected,
  open,
  onOpenChange,
  onToggle,
  onManage,
}: {
  t: Record<string, string>;
  servers: McpServerStatus[];
  selected: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onToggle: (name: string) => void;
  onManage?: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  return (
    <div className="relative">
      <ToolChip
        active={selected.length > 0}
        icon={<PlugZap className="h-3.5 w-3.5" />}
        label={t.mcpPickerHint}
        text={selected.length ? `MCP · ${selected.length}` : "MCP"}
        onClick={() => onOpenChange(!open)}
      />
      {open && (
        <>
          <div className="fixed inset-0 z-30" aria-hidden="true" onClick={() => onOpenChange(false)} />
          <div
            role="menu"
            className="absolute bottom-full start-0 z-40 mb-2 w-72 rounded-xl border border-line-strong bg-surface p-2 shadow-xl shadow-black/30"
          >
            <div className="px-2 pb-1.5 pt-1">
              <div className="text-xs font-semibold text-fg">{t.mcpPickerLabel}</div>
              <div className="text-[11px] text-fg-subtle">{t.mcpPickerHint}</div>
            </div>
            {servers.length === 0 ? (
              <p className="px-2 py-2 text-xs text-fg-muted">{t.mcpPickerEmpty}</p>
            ) : (
              <div className="max-h-64 overflow-y-auto">
                {servers.map((server) => (
                  <label
                    key={server.name}
                    role="menuitemcheckbox"
                    aria-checked={selected.includes(server.name)}
                    className="flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-surface-2"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={selected.includes(server.name)}
                      onChange={() => onToggle(server.name)}
                    />
                    <span className="min-w-0 flex-1">
                      <span dir="ltr" className="block truncate font-mono font-medium text-fg">
                        {server.name}
                      </span>
                      {(server.description || server.tools.length > 0) && (
                        <span dir="auto" className="block truncate text-[11px] text-fg-subtle">
                          {server.description || `${server.tools.length} ${t.mcpTools}`}
                        </span>
                      )}
                    </span>
                    {server.status === "error" && <span className="h-2 w-2 shrink-0 rounded-full bg-danger" />}
                    {server.status === "connected" && <span className="h-2 w-2 shrink-0 rounded-full bg-success" />}
                  </label>
                ))}
              </div>
            )}
            {onManage && (
              <button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                  onManage();
                }}
                className="mt-1 w-full rounded-lg border-t border-line px-2 pt-2 text-start text-xs text-accent hover:underline"
              >
                {t.mcpPickerManage}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function ToolChip({
  active,
  icon,
  label,
  text,
  onClick,
  pressed = false,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  text: string;
  onClick: () => void;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed ? active : undefined}
      onClick={onClick}
      title={label}
      className={`inline-flex h-8 min-w-0 max-w-28 items-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors sm:max-w-40 ${
        active
          ? "border-accent/30 bg-accent-soft text-accent"
          : "border-line bg-canvas text-fg-muted hover:bg-surface-2 hover:text-fg"
      }`}
    >
      {icon}
      <span className="truncate">{text}</span>
    </button>
  );
}

function Modal({
  children,
  onClose,
  labelledBy,
  label,
  wide = false,
  t,
}: {
  children: React.ReactNode;
  onClose: () => void;
  labelledBy?: string;
  label?: string;
  wide?: boolean;
  t: Record<string, string>;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" aria-label={t.closeMenu} onClick={onClose} className="absolute inset-0 bg-black/60" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={label}
        className={`relative w-full ${wide ? "max-w-3xl" : "max-w-lg"} rounded-xl border border-line-strong bg-surface p-5 shadow-2xl shadow-black/60`}
      >
        <IconButton label={t.closeMenu} onClick={onClose} className="absolute end-3 top-3">
          <X className="h-4 w-4" />
        </IconButton>
        {children}
      </div>
    </div>
  );
}

function Message({
  message,
  t,
  actionsMap,
  actionsDisabled,
  resumedActions,
  onApprove,
  onReject,
  onStop,
  liveOutput,
  stoppingIds,
  onContinueWithResult,
  streaming = false,
}: {
  message: ChatMessage;
  t: Record<string, string>;
  actionsMap: Record<string, WorkspaceAction>;
  actionsDisabled: boolean;
  resumedActions: ReadonlySet<string | undefined>;
  onApprove: (action: WorkspaceAction) => void;
  onReject: (id: string) => void;
  onStop: (id: string) => void;
  liveOutput: Record<string, string>;
  stoppingIds: Record<string, boolean>;
  onContinueWithResult: (act: WorkspaceAction) => void;
  streaming?: boolean;
}) {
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

  if (message.role === "user") {
    const skillName = message.meta?.skill;
    return (
      <div className="flex flex-col items-end gap-1">
        {skillName && (
          <span className="inline-flex items-center gap-1 text-[11px] text-fg-subtle">
            <Sparkles className="h-3 w-3 text-accent" aria-hidden="true" />
            {t.skillUsedBadge}
            <code dir="ltr" className="font-mono">/{skillName}</code>
          </span>
        )}
        <div dir="auto" className="chat-user-bubble max-w-[90%] whitespace-pre-wrap break-words rounded-2xl px-4 py-3 text-[15px] leading-relaxed text-fg sm:max-w-[82%]">
          {message.content}
        </div>
      </div>
    );
  }

  const modelLabel = [message.provider, message.model_used].filter(Boolean).join(" / ");

  return (
    <article className="group min-w-0">
      <div className="mb-2.5 flex items-center gap-2.5">
        <div className="chat-welcome-icon grid h-8 w-8 shrink-0 place-items-center rounded-xl text-accent" aria-hidden="true">
          <Cpu className="h-4 w-4" />
        </div>
        <span className="text-[14px] font-semibold text-fg">SmartCore</span>
      </div>
      <div className="min-w-0 sm:ps-[42px]">
        {toolTrace.length > 0 && <ToolTrace t={t} steps={toolTrace} live={streaming} />}

        {message.content ? (
          <Markdown content={message.content} copyLabel={t.copy} copiedLabel={t.copied} />
        ) : streaming && rawActions.length === 0 ? (
          <div className="flex h-7 items-center gap-2 text-[13px] text-fg-subtle">
            <span className="flex gap-1">
              <span className="typing-dot" />
              <span className="typing-dot" />
              <span className="typing-dot" />
            </span>
            {toolTrace.length === 0 && t.thinkingLabel}
          </div>
        ) : null}
        {streaming && message.content && <span className="stream-caret" aria-hidden />}

        {rawActions.length > 0 && (
          <div className="mt-3 space-y-3">
            {rawActions.map((orig) => {
              const act = actionsMap[orig.id] ?? orig;
              return (
                <ActionCard
                  key={act.id}
                  act={act}
                  t={t}
                  busy={actionsDisabled}
                  resumed={resumedActions.has(act.id)}
                  onApprove={onApprove}
                  onReject={onReject}
                  onStop={onStop}
                  liveText={liveOutput[act.id]}
                  stopping={Boolean(stoppingIds[act.id])}
                  onContinueWithResult={onContinueWithResult}
                />
              );
            })}
          </div>
        )}

        {!streaming && (
          <div className="mt-3 flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-line pt-2 text-xs text-fg-muted">
            <button
              type="button"
              aria-label={copied ? t.copied : t.copy}
              title={copied ? t.copied : t.copy}
              onClick={() => void copyMessage()}
              className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-surface transition hover:bg-surface-2 hover:text-fg"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
            {modelLabel && (
              <span dir="ltr" className="font-mono">
                {modelLabel}
              </span>
            )}
            {message.is_fallback === 1 && (
              <Badge tone="warning" className="!py-0">
                {t.fallbackBadge}
              </Badge>
            )}
            {message.key_label && (
              <span dir="ltr" className="font-mono">
                {message.key_label}
              </span>
            )}
            {message.latency_ms > 0 && (
              <span className="tabular">{(message.latency_ms / 1000).toFixed(1)}s</span>
            )}
            {message.total_tokens > 0 && (
              <span className="tabular">{message.total_tokens.toLocaleString("en-US")} tok</span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

function ToolTrace({
  t,
  steps,
  live,
}: {
  t: Record<string, string>;
  steps: Array<{ step: number; tool: string; summary: string }>;
  live: boolean;
}) {
  // Open while the agent is working; collapsed afterwards to keep focus on the answer.
  const [open, setOpen] = useState(live);
  useEffect(() => {
    if (live) setOpen(true);
  }, [live]);
  const last = steps[steps.length - 1];
  return (
    <div className="mb-3 rounded-lg border border-line bg-surface">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-start text-xs text-fg-muted hover:text-fg"
      >
        <Wrench className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
        <span className="tabular shrink-0">
          {steps.length} {t.stepsLabel}
        </span>
        {!open && last && <span className="min-w-0 truncate text-fg-subtle">· {last.summary}</span>}
        <ChevronDown className={`ms-auto h-3.5 w-3.5 shrink-0 text-fg-subtle transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <ol className="space-y-1.5 border-t border-line px-3 py-2.5">
          {steps.map((s, i) => (
            <li key={`${s.step}-${i}`} className="flex items-start gap-2 text-xs">
              <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${live && i === steps.length - 1 ? "animate-pulse bg-accent" : "bg-fg-subtle"}`} />
              <span className="shrink-0 font-mono text-[11px] text-fg-subtle" dir="ltr">
                {s.tool}
              </span>
              <span className="min-w-0 text-fg-muted">{s.summary}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function ActionCard({
  act,
  t,
  busy,
  resumed,
  onApprove,
  onReject,
  onStop,
  liveText,
  stopping,
  onContinueWithResult,
}: {
  act: WorkspaceAction;
  t: Record<string, string>;
  busy: boolean;
  resumed: boolean;
  onApprove: (action: WorkspaceAction) => void;
  onReject: (id: string) => void;
  onStop: (id: string) => void;
  liveText?: string;
  stopping: boolean;
  onContinueWithResult: (act: WorkspaceAction) => void;
}) {
  const pending = act.status === "pending";
  const isShell = act.tool === "run_command" || act.tool === "run_terminal";
  const isMcp = act.tool === "mcp_call";
  const mcpLabel = isMcp ? `${String(act.args.server ?? "")} › ${String(act.args.name ?? "")}` : "";
  const runningShell = (isShell || isMcp) && act.status === "running";
  const finished = act.status === "executed" || act.status === "failed" || act.status === "cancelled";
  const statusBadge =
    act.status === "executed" ? (
      <Badge tone="success" dot>
        {t.actionExecuted}
      </Badge>
    ) : act.status === "rejected" ? (
      <Badge tone="neutral">{t.actionRejected}</Badge>
    ) : act.status === "running" ? (
      <Badge tone="info" dot>
        {t.actionRunning}
      </Badge>
    ) : act.status === "failed" ? (
      <Badge tone="danger" dot>
        {t.actionFailed}
      </Badge>
    ) : act.status === "cancelled" ? (
      <Badge tone="warning">{t.actionCancelled}</Badge>
    ) : null;

  return (
    <div className={`overflow-hidden rounded-lg border ${pending ? "border-warning/30" : "border-line"} bg-surface`}>
      <div className={`flex flex-wrap items-center gap-2 px-3 py-2 text-xs ${pending ? "bg-warning/[0.06]" : ""}`}>
        {isShell ? (
          <Terminal className={`h-3.5 w-3.5 ${pending ? "text-warning" : "text-fg-subtle"}`} />
        ) : isMcp ? (
          <PlugZap className={`h-3.5 w-3.5 ${pending ? "text-warning" : "text-fg-subtle"}`} />
        ) : (
          <ShieldAlert className={`h-3.5 w-3.5 ${pending ? "text-warning" : "text-fg-subtle"}`} />
        )}
        <span className={`font-medium ${pending ? "text-warning" : "text-fg"}`}>
          {pending ? t.pendingApprovalTitle : isMcp ? t.mcpActionTitle : act.tool}
        </span>
        <span className="ms-auto flex items-center gap-1.5">
          {act.risk_level === "high" && <Badge tone="danger">{t.highRiskBadge}</Badge>}
          {pending ? (
            <code dir="ltr" className="font-mono text-[11px] text-fg-subtle">
              {isMcp ? mcpLabel : act.tool}
            </code>
          ) : (
            statusBadge
          )}
        </span>
      </div>
      <pre dir="ltr" className="max-h-56 overflow-auto border-t border-line bg-canvas px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-fg-muted">
        {act.preview}
      </pre>

      {pending ? (
        <div className="flex flex-wrap gap-2 border-t border-line px-3 py-2.5">
          <Button size="sm" variant="primary" onClick={() => onApprove(act)} disabled={busy} icon={<Check className="h-3.5 w-3.5" />}>
            {t.approveActionBtn}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onReject(act.id)} disabled={busy}>
            {t.rejectActionBtn}
          </Button>
        </div>
      ) : runningShell ? (
        <div className="border-t border-line">
          <div className="flex items-center gap-2 px-3 py-1.5 text-[11px] text-fg-subtle">
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent" aria-hidden="true" />
            <span>{isMcp ? `${t.actionRunning} · ${mcpLabel}` : t.commandLiveOutput}</span>
            <Button
              size="sm"
              variant="secondary"
              className="ms-auto"
              onClick={() => onStop(act.id)}
              disabled={stopping}
              icon={<Square className="h-3 w-3" />}
            >
              {stopping ? t.stoppingCommand : t.stopCommandBtn}
            </Button>
          </div>
          {liveText !== undefined && <LiveCommandOutput text={liveText} placeholder={t.commandWaitingOutput} />}
        </div>
      ) : (
        (act.output || act.error || finished) && (
          <div className="border-t border-line">
            {(act.output || act.error) && (
              <pre
                dir={isMcp ? "auto" : "ltr"}
                className={`max-h-40 overflow-auto px-3 py-2.5 font-mono text-[11.5px] leading-relaxed ${isMcp ? "whitespace-pre-wrap break-words" : ""} ${act.error && !act.output ? "text-danger" : "text-fg-muted"}`}
              >
                {act.output || act.error}
              </pre>
            )}
            {!resumed && finished && (
              <div className="px-3 py-2">
                <Button size="sm" variant="subtle" disabled={busy} onClick={() => onContinueWithResult(act)}>
                  {t.continueWithResultBtn}
                </Button>
              </div>
            )}
          </div>
        )
      )}
    </div>
  );
}

const LIVE_OUTPUT_LIMIT = 60_000;

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function LiveCommandOutput({ text, placeholder }: { text: string; placeholder: string }) {
  const ref = useRef<HTMLPreElement | null>(null);
  // Follow new output while the user is at the bottom; leave them alone if they scrolled up.
  useEffect(() => {
    const el = ref.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 64) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={ref}
      dir="ltr"
      aria-live="polite"
      className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-line bg-canvas px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-fg-muted"
    >
      {text || <span className="text-fg-subtle">{placeholder}</span>}
    </pre>
  );
}

interface SlashItem {
  name: string;
  title: string;
  description: string;
  hint: string;
  mode?: SkillMode | null;
  builtin: boolean;
}

function SlashMenu({
  t,
  items,
  activeIndex,
  onHover,
  onPick,
}: {
  t: Record<string, string>;
  items: SlashItem[];
  activeIndex: number;
  onHover: (index: number) => void;
  onPick: (item: SlashItem) => void;
}) {
  const listRef = useRef<HTMLUListElement | null>(null);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);
  return (
    <div className="absolute inset-x-4 bottom-full z-20 mb-2 overflow-hidden rounded-xl border border-line-strong bg-surface shadow-xl shadow-black/30 sm:inset-x-6">
      <ul ref={listRef} role="listbox" aria-label="Slash commands" className="max-h-72 overflow-auto py-1">
        {items.map((item, index) => (
          <li
            key={item.name}
            data-index={index}
            role="option"
            aria-selected={index === activeIndex}
            onMouseEnter={() => onHover(index)}
            onMouseDown={(e) => {
              // Keep focus in the composer.
              e.preventDefault();
              onPick(item);
            }}
            className={`flex cursor-pointer items-start gap-3 px-3 py-2 ${index === activeIndex ? "bg-surface-2" : ""}`}
          >
            <code dir="ltr" className="mt-0.5 shrink-0 font-mono text-[13px] font-semibold text-fg">
              /{item.name}
            </code>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-fg">
                {item.title !== item.name && item.title}
                {!item.builtin && <span className="text-[10.5px] text-fg-subtle">· {modeLabel(item.mode ?? null, t)}</span>}
                {item.hint && (
                  <span dir="auto" className="text-[11px] text-fg-subtle">
                    {item.hint}
                  </span>
                )}
              </span>
              <span className="line-clamp-1 text-[11.5px] text-fg-muted">{item.description}</span>
            </span>
          </li>
        ))}
      </ul>
      <div className="border-t border-line px-3 py-1.5 text-[10.5px] text-fg-subtle">{t.slashMenuHint}</div>
    </div>
  );
}
