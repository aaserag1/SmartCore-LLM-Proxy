import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/*
 * Shared UI primitives. All colours come from the semantic tokens in
 * index.css (surface / line / fg / accent / status) — do not hard-code
 * slate-* or gradients here.
 */

type AccentTone = "emerald" | "cyan" | "amber" | "violet" | "rose";
export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

/* ------------------------------------------------------------------ Card */

export function Panel({
  children,
  className = "",
  padded = false,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section className={cx("rounded-[var(--radius-card)] border border-line bg-surface", padded && "p-5", className)}>
      {children}
    </section>
  );
}

/** Alias with default padding, for new code. */
export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <Panel padded className={className}>
      {children}
    </Panel>
  );
}

export function PanelHeader({
  title,
  description,
  icon: Icon,
  // Kept for API compatibility; icons are intentionally neutral now so the
  // single accent colour stays meaningful.
  tone: _tone = "emerald",
  badge,
  actions,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  tone?: AccentTone;
  badge?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-b border-line pb-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        {Icon && (
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line bg-surface-2 text-fg-muted">
            <Icon className="h-4 w-4" />
          </div>
        )}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight text-fg">{title}</h2>
            {badge}
          </div>
          {description && <p className="mt-0.5 max-w-2xl text-[13px] leading-relaxed text-fg-muted">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Small header used inside a Card: title on the start side, actions on the end. */
export function SectionTitle({
  title,
  hint,
  actions,
}: {
  title: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 items-baseline gap-2">
        <h3 className="text-[13px] font-semibold text-fg">{title}</h3>
        {hint && <span className="truncate text-xs text-fg-subtle">{hint}</span>}
      </div>
      {actions && <div className="flex items-center gap-1.5">{actions}</div>}
    </div>
  );
}

/* --------------------------------------------------------------- Buttons */

type ButtonVariant = "primary" | "secondary" | "subtle" | "danger";
type ButtonSize = "sm" | "md";

const buttonVariants: Record<ButtonVariant, string> = {
  primary: "border border-transparent bg-accent text-accent-fg hover:bg-accent-hover",
  secondary: "border border-line-strong bg-surface-2 text-fg hover:bg-surface-3",
  subtle: "border border-transparent bg-transparent text-fg-muted hover:bg-surface-2 hover:text-fg",
  danger: "border border-danger/25 bg-danger/10 text-danger hover:bg-danger/15",
};

const buttonSizes: Record<ButtonSize, string> = {
  sm: "h-8 gap-1.5 rounded-lg px-2.5 text-xs",
  md: "h-9 gap-2 rounded-lg px-3.5 text-[13px]",
};

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  className = "",
  type = "button",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
}) {
  return (
    <button
      {...props}
      type={type}
      className={cx(
        "inline-flex shrink-0 items-center justify-center font-medium transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-45",
        buttonSizes[size],
        buttonVariants[variant],
        className,
      )}
    >
      {icon}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  children,
  onClick,
  disabled = false,
  className = "",
  ...aria
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
} & Pick<ButtonHTMLAttributes<HTMLButtonElement>, "aria-expanded" | "aria-controls">) {
  return (
    <button
      {...aria}
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={cx(
        "grid h-8 w-8 place-items-center rounded-lg border border-transparent text-fg-muted transition-colors hover:border-line hover:bg-surface-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-45",
        className,
      )}
    >
      {children}
    </button>
  );
}

/* ---------------------------------------------------------- Status bits */

const dotTones: Record<StatusTone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
  neutral: "bg-fg-subtle",
};

const badgeTones: Record<StatusTone, string> = {
  success: "border-success/20 bg-success/10 text-success",
  warning: "border-warning/20 bg-warning/10 text-warning",
  danger: "border-danger/20 bg-danger/10 text-danger",
  info: "border-info/20 bg-info/10 text-info",
  neutral: "border-line bg-surface-2 text-fg-muted",
};

export function StatusDot({ tone, pulse = false }: { tone: StatusTone; pulse?: boolean }) {
  return (
    <span className="relative inline-flex h-2 w-2 shrink-0">
      {pulse && <span className={cx("absolute inset-0 animate-ping rounded-full opacity-50", dotTones[tone])} />}
      <span className={cx("relative inline-flex h-2 w-2 rounded-full", dotTones[tone])} />
    </span>
  );
}

export function Badge({
  tone = "neutral",
  dot = false,
  children,
  className = "",
}: {
  tone?: StatusTone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
        badgeTones[tone],
        className,
      )}
    >
      {dot && <span className={cx("h-1.5 w-1.5 rounded-full", dotTones[tone])} />}
      {children}
    </span>
  );
}

/** Gateway status → tone, shared by sidebar, topbar and dashboard. */
export function gatewayTone(status: string | undefined): StatusTone {
  if (status === "running") return "success";
  if (status === "starting") return "warning";
  if (status === "error") return "danger";
  return "neutral";
}

/* ------------------------------------------------------------- Metrics */

export function Stat({
  label,
  value,
  unit,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  hint?: ReactNode;
  tone?: StatusTone;
}) {
  const valueTone =
    tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : tone === "success" ? "text-success" : "text-fg";
  return (
    <div className="min-w-0">
      <div className="truncate text-xs text-fg-muted">{label}</div>
      <div className="mt-1.5 flex items-baseline gap-1">
        <span className={cx("tabular text-2xl font-semibold tracking-tight", valueTone)}>{value}</span>
        {unit && <span className="text-xs text-fg-subtle">{unit}</span>}
      </div>
      {hint && <div className="mt-1 truncate text-xs text-fg-subtle">{hint}</div>}
    </div>
  );
}

/* ------------------------------------------------------ Empty / loading */

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className = "",
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("flex flex-col items-center justify-center rounded-lg border border-dashed border-line px-6 py-8 text-center", className)}>
      {Icon && (
        <div className="mb-3 grid h-9 w-9 place-items-center rounded-lg border border-line bg-surface-2 text-fg-subtle">
          <Icon className="h-4 w-4" />
        </div>
      )}
      <p className="text-[13px] font-medium text-fg">{title}</p>
      {description && <p className="mt-1 max-w-sm text-xs leading-relaxed text-fg-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={cx("skeleton", className)} />;
}
