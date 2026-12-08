import { useEffect, useRef, useState } from "react";
import {
  Bot,
  Globe,
  KeyRound,
  MessageSquarePlus,
  Send,
  Sparkles,
  Trash2,
  User,
} from "lucide-react";
import { api, getApiBase } from "../api";
import type {
  ChatMessage,
  ConversationDetail,
  ConversationSummary,
  KeyInventoryResponse,
} from "../types";

interface ChatViewProps {
  t: Record<string, string>;
  models: string[];
  keyInventory: KeyInventoryResponse | null;
  onStatsRefresh: () => void;
}

export function ChatView({
  t,
  models,
  keyInventory,
  onStatsRefresh,
}: ChatViewProps) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeChat, setActiveChat] = useState<ConversationDetail | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>(models[0] || "smart-core");
  const [preferredProvider, setPreferredProvider] = useState<string>("");
  const [preferredKeyIndex, setPreferredKeyIndex] = useState<number | null>(null);
  const [useBrowser, setUseBrowser] = useState(false);
  const [input, setInput] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [streamMeta, setStreamMeta] = useState<Record<string, unknown> | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadList = async () => {
    const res = await api.listChats();
    setConversations(res.conversations);
    if (!activeChat && res.conversations.length > 0) {
      const detail = await api.getChat(res.conversations[0].id);
      setActiveChat(detail);
      setSelectedModel(detail.model || models[0] || "smart-core");
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeChat?.messages.length, streamingText]);

  const handleCreateChat = async () => {
    setError(null);
    const created = await api.createChat(t.newChat, selectedModel);
    const detail = await api.getChat(created.id);
    setConversations((prev) => [created, ...prev]);
    setActiveChat(detail);
  };

  const handleSelectChat = async (id: string) => {
    setError(null);
    const detail = await api.getChat(id);
    setActiveChat(detail);
    if (detail.model) setSelectedModel(detail.model);
  };

  const handleDeleteChat = async (id: string) => {
    await api.deleteChat(id);
    const remaining = conversations.filter((c) => c.id !== id);
    setConversations(remaining);
    if (activeChat?.id === id) {
      if (remaining.length > 0) {
        setActiveChat(await api.getChat(remaining[0].id));
      } else {
        setActiveChat(null);
      }
    }
  };

  const configuredProviders =
    keyInventory?.providers.filter((p) => p.configured) ?? [];
  const selectedProviderEntry = configuredProviders.find(
    (p) => p.provider === preferredProvider
  );

  const handleSend = async () => {
    const text = input.trim();
    if (!text || sending) return;

    setError(null);
    setSending(true);
    setStreamingText("");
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
      await api.streamMessage(
        targetId,
        {
          content: text,
          model: selectedModel,
          preferred_provider: preferredProvider || null,
          preferred_key_index: preferredKeyIndex,
          use_browser: useBrowser,
        },
        (ev) => {
          if (ev.type === "meta") {
            setStreamMeta(ev);
          } else if (ev.type === "delta" && typeof ev.content === "string") {
            accumulated += ev.content;
            setStreamingText(accumulated);
          } else if (ev.type === "error" && typeof ev.message === "string") {
            setError(ev.message);
          }
        }
      );

      const refreshed = await api.getChat(targetId);
      setActiveChat(refreshed);
      const listRes = await api.listChats();
      setConversations(listRes.conversations);
      onStatsRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message.");
    } finally {
      setStreamingText("");
      setStreamMeta(null);
      setSending(false);
    }
  };

  return (
    <div className="grid h-[calc(100vh-8.5rem)] min-h-[520px] grid-cols-1 gap-4 lg:grid-cols-12">
      <div className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/70 p-3 lg:col-span-3">
        <button
          onClick={handleCreateChat}
          className="mb-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-3 py-2 text-sm font-medium text-slate-950 transition hover:bg-emerald-400"
        >
          <MessageSquarePlus className="h-4 w-4" />
          {t.newChat}
        </button>

        <div className="flex-1 space-y-1.5 overflow-y-auto">
          {conversations.map((conv) => {
            const active = conv.id === activeChat?.id;
            return (
              <div
                key={conv.id}
                className={`group flex items-center justify-between rounded-xl px-3 py-2 text-sm transition ${
                  active
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
                }`}
              >
                <button
                  onClick={() => void handleSelectChat(conv.id)}
                  className="min-w-0 flex-1 truncate text-start"
                >
                  {conv.title}
                </button>
                <button
                  onClick={() => void handleDeleteChat(conv.id)}
                  title={t.deleteChat}
                  className="ms-2 opacity-0 transition group-hover:opacity-100 text-slate-500 hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/70 lg:col-span-9">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 px-4 py-3 text-xs">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
            <span className="text-slate-400">{t.modelGroup}:</span>
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {(models.length > 0 ? models : ["smart-core", "smart-reasoning"]).map(
                (m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                )
              )}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
            <span className="text-slate-400">{t.providerOverride}:</span>
            <select
              value={preferredProvider}
              onChange={(e) => {
                setPreferredProvider(e.target.value);
                setPreferredKeyIndex(null);
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-slate-100 focus:border-emerald-500 focus:outline-none"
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
                value={preferredKeyIndex ?? ""}
                onChange={(e) =>
                  setPreferredKeyIndex(e.target.value ? Number(e.target.value) : null)
                }
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-slate-100 focus:border-emerald-500 focus:outline-none"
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

          <button
            onClick={() => setUseBrowser((v) => !v)}
            className={`ms-auto inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 transition ${
              useBrowser
                ? "border-cyan-500/50 bg-cyan-500/15 text-cyan-300"
                : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
            }`}
          >
            <Globe className="h-3.5 w-3.5" />
            {t.useBrowserTool}
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {!activeChat || (activeChat.messages.length === 0 && !streamingText) ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <div className="mb-3 rounded-2xl bg-emerald-500/10 p-3 text-emerald-400 ring-1 ring-emerald-500/20">
                <Bot className="h-7 w-7" />
              </div>
              <h3 className="text-base font-semibold text-white">{t.emptyChatTitle}</h3>
              <p className="mt-1 max-w-md text-sm text-slate-400">{t.emptyChatDesc}</p>
              <p className="mt-2 rounded-lg bg-slate-800/70 px-3 py-1 text-xs text-cyan-300">
                {t.chatToolsHint}
              </p>
            </div>
          ) : (
            <>
              {activeChat.messages.map((msg) => (
                <MessageBubble key={msg.id} message={msg} t={t} />
              ))}
              {streamingText && (
                <MessageBubble
                  message={{
                    id: "streaming",
                    conversation_id: activeChat.id,
                    role: "assistant",
                    content: streamingText,
                    model_requested: selectedModel,
                    model_used: String(streamMeta?.model_used ?? selectedModel),
                    provider: String(streamMeta?.provider ?? ""),
                    key_label: String(streamMeta?.key_label ?? ""),
                    is_fallback: streamMeta?.is_fallback ? 1 : 0,
                    latency_ms: 0,
                    total_tokens: 0,
                    created_at: "",
                  }}
                  t={t}
                />
              )}
            </>
          )}
          <div ref={bottomRef} />
        </div>

        {error && (
          <div className="mx-4 mb-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="border-t border-slate-800 p-3">
          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={t.chatPlaceholder}
              className="flex-1 resize-none rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />
            <button
              onClick={() => void handleSend()}
              disabled={sending || !input.trim()}
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-emerald-500 px-4 text-sm font-medium text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              {sending ? t.sending : t.send}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function renderSafeContent(content: string) {
  const regex = /!\[([^\]]*)\]\((\/api\/media\/files\/(?:browser|images|videos)\/[A-Za-z0-9_.\-]+)\)/g;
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
}: {
  message: ChatMessage;
  t: Record<string, string>;
}) {
  const isUser = message.role === "user";
  return (
    <div className={`flex gap-3 ${isUser ? "justify-end" : "justify-start"}`}>
      {!isUser && (
        <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
          <Bot className="h-4 w-4" />
        </div>
      )}
      <div
        className={`max-w-[82%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
          isUser
            ? "bg-emerald-600/20 text-slate-100 ring-1 ring-emerald-500/30"
            : "bg-slate-800/70 text-slate-100 ring-1 ring-slate-700/80"
        }`}
      >
        {renderSafeContent(message.content)}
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
