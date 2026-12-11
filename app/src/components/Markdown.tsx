import { memo, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy } from "lucide-react";
import { getApiBase } from "../api";

/*
 * Chat markdown renderer.
 *
 * Safety: react-markdown never renders raw HTML (no rehype-raw), and images are
 * only shown when they point at Studio's own media endpoint — the same rule the
 * old renderSafeContent() enforced — so model output cannot load remote
 * trackers. Links open in the system browser via target=_blank.
 */

const SAFE_MEDIA = /^\/api\/media\/files\/(?:browser|computer|images|videos)\/[A-Za-z0-9_.-]+$/;

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (node && typeof node === "object" && "props" in node) {
    return textOf((node as { props: { children?: ReactNode } }).props.children);
  }
  return "";
}

function CodeBlock({ language, copyLabel, copiedLabel, children }: {
  language: string;
  copyLabel: string;
  copiedLabel: string;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(textOf(children).replace(/\n$/, ""));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // clipboard may be unavailable
    }
  };
  return (
    <div dir="ltr" className="group/code my-3 overflow-hidden rounded-lg border border-line bg-canvas">
      <div className="flex h-9 items-center justify-between border-b border-line bg-surface px-3 text-xs text-fg-muted">
        <span className="font-mono">{language || "text"}</span>
        <button
          type="button"
          onClick={() => void copy()}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-surface-2 hover:text-fg"
        >
          {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
          {copied ? copiedLabel : copyLabel}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 text-[12.5px] leading-relaxed">{children}</pre>
    </div>
  );
}

const components: Components = {
  p: ({ children }) => <p dir="auto">{children}</p>,
  li: ({ children }) => <li dir="auto">{children}</li>,
  code: ({ className, children }) => {
    const isBlock = /language-|hljs/.test(className ?? "");
    if (isBlock) {
      return (
        <code className={`${className ?? ""} font-mono`}>
          {children}
        </code>
      );
    }
    return (
      <code dir="ltr" className="rounded border border-line bg-surface-2 px-1 py-px font-mono text-[0.86em] text-fg">
        {children}
      </code>
    );
  },
  img: ({ src, alt }) => {
    const url = typeof src === "string" ? src : "";
    if (!SAFE_MEDIA.test(url)) {
      return <span className="text-fg-subtle">[{alt || "image"}]</span>;
    }
    return (
      <img
        src={`${getApiBase()}${url}`}
        alt={alt ?? "Media"}
        className="my-2 max-h-80 rounded-lg border border-line object-contain"
      />
    );
  },
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-info underline decoration-info/40 underline-offset-2 hover:decoration-info"
    >
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-lg border border-line">
      <table className="w-full text-[13px]">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border-b border-line bg-surface-2 px-3 py-2 text-start font-semibold">{children}</th>,
  td: ({ children }) => <td className="border-b border-line px-3 py-2 align-top">{children}</td>,
};

export const Markdown = memo(function Markdown({ content, copyLabel, copiedLabel }: {
  content: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  const renderers = useMemo<Components>(() => ({
    ...components,
    pre: ({ children }) => {
      const child = Array.isArray(children) ? children[0] : children;
      const className =
        child && typeof child === "object" && "props" in child
          ? String((child as { props: { className?: string } }).props.className ?? "")
          : "";
      const language = /language-([\w-]+)/.exec(className)?.[1] ?? "";
      return <CodeBlock language={language} copyLabel={copyLabel} copiedLabel={copiedLabel}>{children}</CodeBlock>;
    },
  }), [copyLabel, copiedLabel]);
  return (
    <div dir="auto" className="chat-prose">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={renderers}>
        {content}
      </ReactMarkdown>
    </div>
  );
});
