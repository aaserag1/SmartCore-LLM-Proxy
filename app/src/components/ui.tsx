import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

type AccentTone = "emerald" | "cyan" | "amber" | "violet" | "rose";

const iconTones: Record<AccentTone, string> = {
  emerald: "from-emerald-400/15 to-teal-400/10 text-emerald-300 ring-emerald-300/15",
  cyan: "from-cyan-400/15 to-sky-400/10 text-cyan-300 ring-cyan-300/15",
  amber: "from-amber-400/15 to-orange-400/10 text-amber-300 ring-amber-300/15",
  violet: "from-violet-400/15 to-fuchsia-400/10 text-violet-300 ring-violet-300/15",
  rose: "from-rose-400/15 to-pink-400/10 text-rose-300 ring-rose-300/15",
};

export function Panel({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <section className={`ui-panel rounded-2xl border border-white/[0.07] bg-slate-900/55 shadow-xl shadow-black/10 ${className}`}>{children}</section>;
}

export function PanelHeader({
  title,
  description,
  icon: Icon,
  tone = "emerald",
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
    <div className="flex flex-col gap-4 border-b border-white/[0.06] pb-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        {Icon && (
          <div className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br ring-1 ${iconTones[tone]}`}>
            <Icon className="h-[18px] w-[18px]" />
          </div>
        )}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold tracking-tight text-white">{title}</h2>
            {badge}
          </div>
          {description && <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-400">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

type ButtonVariant = "primary" | "secondary" | "subtle" | "danger";
type ButtonSize = "sm" | "md";

const buttonVariants: Record<ButtonVariant, string> = {
  primary: "border border-emerald-300/20 bg-gradient-to-br from-emerald-400 to-teal-300 text-slate-950 shadow-lg shadow-emerald-500/10 hover:brightness-110",
  secondary: "border border-white/[0.09] bg-white/[0.035] text-slate-200 hover:border-white/[0.15] hover:bg-white/[0.07]",
  subtle: "border border-transparent bg-transparent text-slate-400 hover:bg-white/[0.05] hover:text-slate-100",
  danger: "border border-rose-400/20 bg-rose-400/10 text-rose-200 hover:bg-rose-400/15",
};

const buttonSizes: Record<ButtonSize, string> = {
  sm: "min-h-9 gap-2 rounded-xl px-3 text-xs",
  md: "min-h-10 gap-2 rounded-xl px-4 text-sm",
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
      className={`inline-flex shrink-0 items-center justify-center font-semibold transition duration-150 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 ${buttonSizes[size]} ${buttonVariants[variant]} ${className}`}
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
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`grid h-9 w-9 place-items-center rounded-xl border border-white/[0.08] bg-white/[0.025] text-slate-300 transition hover:border-white/[0.14] hover:bg-white/[0.07] hover:text-white disabled:cursor-not-allowed disabled:opacity-45 ${className}`}
    >
      {children}
    </button>
  );
}
