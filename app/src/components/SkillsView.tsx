import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, BookOpen, Copy, Pencil, Play, Plus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { api } from "../api";
import type { SkillDetail, SkillMode, SkillSavePayload, SkillSummary } from "../types";
import { Markdown } from "./Markdown";
import { Badge, Button, EmptyState, IconButton, Panel, PanelHeader, Skeleton } from "./ui";

interface SkillsViewProps {
  t: Record<string, string>;
  workspaceRoot?: string | null;
  onUseSkill: (name: string) => void;
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const RESERVED = new Set(["pc", "web", "image"]);
const MODES: Array<SkillMode | ""> = ["", "workspace", "computer", "browser", "chat"];

const FIELD =
  "w-full rounded-lg border border-line bg-canvas px-3 py-2 text-[13px] text-fg placeholder:text-fg-subtle focus:border-line-strong focus:outline-none";

interface Draft extends SkillSavePayload {
  name: string;
  isNew: boolean;
}

export function skillTitle(skill: Pick<SkillSummary, "name" | "title_ar">, t: Record<string, string>): string {
  return t.skillsLocale === "ar" && skill.title_ar ? skill.title_ar : skill.name;
}

export function skillDescription(skill: Pick<SkillSummary, "description" | "description_ar">, t: Record<string, string>): string {
  return t.skillsLocale === "ar" && skill.description_ar ? skill.description_ar : skill.description;
}

export function modeLabel(mode: SkillMode | null | "", t: Record<string, string>): string {
  switch (mode) {
    case "workspace":
      return t.skillsModeWorkspace;
    case "computer":
      return t.skillsModeComputer;
    case "browser":
      return t.skillsModeBrowser;
    case "chat":
      return t.skillsModeChat;
    default:
      return t.skillsModeAuto;
  }
}

export function SkillsView({ t, workspaceRoot, onUseSkill }: SkillsViewProps) {
  const [skills, setSkills] = useState<SkillSummary[] | null>(null);
  const [loadErrors, setLoadErrors] = useState<Array<{ path: string; error: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<SkillDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  const refresh = async () => {
    try {
      const res = await api.listSkills(workspaceRoot);
      setSkills(res.skills);
      setLoadErrors(res.errors);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSkills((prev) => prev ?? []);
    }
  };

  useEffect(() => {
    void refresh();
  }, [workspaceRoot]);

  const groups = useMemo(() => {
    const order: Array<SkillSummary["source"]> = ["project", "user", "builtin"];
    const labels: Record<SkillSummary["source"], string> = {
      project: t.skillsSourceProject,
      user: t.skillsSourceUser,
      builtin: t.skillsSourceBuiltin,
    };
    return order
      .map((source) => ({ source, label: labels[source], items: (skills ?? []).filter((s) => s.source === source) }))
      .filter((group) => group.items.length > 0);
  }, [skills, t]);

  const toggle = async (skill: SkillSummary) => {
    setError(null);
    try {
      await api.setSkillEnabled(skill.name, !skill.enabled);
      setSkills((prev) => prev?.map((s) => (s.name === skill.name ? { ...s, enabled: !s.enabled } : s)) ?? prev);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const openDetail = async (skill: SkillSummary) => {
    setError(null);
    try {
      setViewing(await api.getSkill(skill.name, workspaceRoot));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const startEdit = async (skill: SkillSummary | null, duplicate = false) => {
    setError(null);
    if (!skill) {
      setDraft({
        name: "",
        isNew: true,
        description: "",
        description_ar: "",
        title_ar: "",
        mode: null,
        allow_mutations: null,
        argument_hint: "",
        body: "",
      });
      return;
    }
    try {
      const full = await api.getSkill(skill.name, workspaceRoot);
      setViewing(null);
      setDraft({
        name: duplicate ? `${full.name}-copy`.slice(0, 48) : full.name,
        isNew: duplicate,
        description: full.description,
        description_ar: full.description_ar,
        title_ar: full.title_ar,
        mode: full.mode,
        allow_mutations: full.allow_mutations,
        argument_hint: full.argument_hint,
        body: full.body,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const remove = async (skill: SkillSummary) => {
    if (!window.confirm(t.skillsDeleteConfirm)) return;
    setError(null);
    try {
      await api.deleteSkill(skill.name);
      setViewing(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const nameError =
    draft && draft.isNew && draft.name && (!NAME_RE.test(draft.name) || RESERVED.has(draft.name));
  const canSave = Boolean(draft && NAME_RE.test(draft.name) && !RESERVED.has(draft.name) && draft.description.trim() && draft.body.trim());

  const save = async () => {
    if (!draft || !canSave) return;
    setSaving(true);
    setError(null);
    try {
      const { name, isNew: _isNew, ...payload } = draft;
      await api.saveSkill(name, payload);
      setDraft(null);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <Panel className="space-y-5 p-5 sm:p-6">
        <PanelHeader
          icon={Sparkles}
          title={t.skillsTitle}
          description={t.skillsSubtitle}
          actions={
            <>
              <Button size="sm" variant="secondary" onClick={() => void refresh()} icon={<RefreshCw className="h-3.5 w-3.5" />}>
                {t.skillsRefresh}
              </Button>
              <Button size="sm" variant="primary" onClick={() => void startEdit(null)} icon={<Plus className="h-3.5 w-3.5" />}>
                {t.skillsNew}
              </Button>
            </>
          }
        />

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/[0.06] px-3 py-2 text-[13px] text-danger">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">{error}</span>
            <IconButton label={t.skillsCancel} onClick={() => setError(null)} className="h-6 w-6">
              <X className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        )}

        {loadErrors.length > 0 && (
          <div className="rounded-lg border border-warning/30 bg-warning/[0.06] px-3 py-2 text-xs text-warning">
            <p className="font-medium">{t.skillsLoadErrors}</p>
            <ul className="mt-1 space-y-0.5" dir="ltr">
              {loadErrors.map((item) => (
                <li key={item.path} className="font-mono text-[11px]">
                  {item.path}: {item.error}
                </li>
              ))}
            </ul>
          </div>
        )}

        {skills === null ? (
          <div className="grid gap-3 md:grid-cols-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-28 rounded-lg" />
            ))}
          </div>
        ) : skills.length === 0 ? (
          <EmptyState icon={BookOpen} title={t.skillsEmpty} />
        ) : (
          groups.map((group) => (
            <section key={group.source} className="space-y-2.5">
              <h3 className="text-xs font-medium text-fg-subtle">{group.label}</h3>
              <div className="grid gap-3 md:grid-cols-2">
                {group.items.map((skill) => (
                  <SkillCard
                    key={skill.name}
                    skill={skill}
                    t={t}
                    onToggle={() => void toggle(skill)}
                    onView={() => void openDetail(skill)}
                    onUse={() => onUseSkill(skill.name)}
                    onEdit={() => void startEdit(skill, !skill.editable)}
                    onDelete={skill.editable ? () => void remove(skill) : undefined}
                  />
                ))}
              </div>
            </section>
          ))
        )}
      </Panel>

      {viewing && (
        <Modal onClose={() => setViewing(null)} closeLabel={t.skillsCancel}>
          <div className="flex flex-wrap items-center gap-2 pe-8">
            <code dir="ltr" className="font-mono text-[15px] font-semibold text-fg">
              /{viewing.name}
            </code>
            <span className="text-[13px] text-fg-muted">{skillTitle(viewing, t) !== viewing.name && skillTitle(viewing, t)}</span>
            <Badge tone="neutral">{modeLabel(viewing.mode, t)}</Badge>
            {viewing.allow_mutations === false && <Badge tone="info">{t.skillsReadOnly}</Badge>}
          </div>
          <p className="mt-2 text-[13px] leading-relaxed text-fg-muted">{skillDescription(viewing, t)}</p>
          <div dir="ltr" className="mt-4 max-h-[55vh] overflow-auto rounded-lg border border-line bg-canvas px-4 py-3 text-start">
            <Markdown content={viewing.body} copyLabel={t.copy} copiedLabel={t.copied} />
          </div>
          <p dir="ltr" className="mt-2 truncate font-mono text-[11px] text-fg-subtle" title={viewing.path}>
            {viewing.path}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" icon={<Play className="h-3.5 w-3.5" />} onClick={() => onUseSkill(viewing.name)}>
              {t.skillsUse}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={viewing.editable ? <Pencil className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              onClick={() => void startEdit(viewing, !viewing.editable)}
            >
              {viewing.editable ? t.skillsEdit : t.skillsDuplicate}
            </Button>
          </div>
        </Modal>
      )}

      {draft && (
        <Modal onClose={() => setDraft(null)} closeLabel={t.skillsCancel} wide>
          <h2 className="pe-8 text-[15px] font-semibold text-fg">{draft.isNew ? t.skillsNew : `/${draft.name}`}</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {draft.isNew && (
              <label className="space-y-1.5 text-xs text-fg-muted">
                <span>{t.skillsFieldName}</span>
                <input
                  dir="ltr"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })}
                  placeholder="my-skill"
                  className={`${FIELD} font-mono ${nameError ? "border-danger/60" : ""}`}
                />
              </label>
            )}
            <label className="space-y-1.5 text-xs text-fg-muted">
              <span>{t.skillsFieldTitleAr}</span>
              <input
                value={draft.title_ar}
                onChange={(e) => setDraft({ ...draft, title_ar: e.target.value })}
                className={FIELD}
              />
            </label>
            <label className="space-y-1.5 text-xs text-fg-muted sm:col-span-2">
              <span>{t.skillsFieldDescription}</span>
              <textarea
                dir="auto"
                rows={2}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                className={`${FIELD} resize-y`}
              />
            </label>
            <label className="space-y-1.5 text-xs text-fg-muted sm:col-span-2">
              <span>{t.skillsFieldDescriptionAr}</span>
              <input
                value={draft.description_ar}
                onChange={(e) => setDraft({ ...draft, description_ar: e.target.value })}
                className={FIELD}
              />
            </label>
            <label className="space-y-1.5 text-xs text-fg-muted">
              <span>{t.skillsFieldMode}</span>
              <select
                value={draft.mode ?? ""}
                onChange={(e) => setDraft({ ...draft, mode: (e.target.value || null) as SkillMode | null })}
                className={FIELD}
              >
                {MODES.map((mode) => (
                  <option key={mode || "auto"} value={mode}>
                    {modeLabel(mode, t)}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1.5 text-xs text-fg-muted">
              <span>{t.skillsFieldArgumentHint}</span>
              <input
                dir="auto"
                value={draft.argument_hint}
                onChange={(e) => setDraft({ ...draft, argument_hint: e.target.value })}
                className={FIELD}
              />
            </label>
            <label className="flex items-center gap-2 text-[13px] text-fg-muted sm:col-span-2">
              <input
                type="checkbox"
                checked={draft.allow_mutations === false}
                onChange={(e) => setDraft({ ...draft, allow_mutations: e.target.checked ? false : null })}
              />
              {t.skillsFieldReadOnly}
            </label>
            <label className="space-y-1.5 text-xs text-fg-muted sm:col-span-2">
              <span>{t.skillsFieldBody}</span>
              <textarea
                dir="auto"
                rows={14}
                value={draft.body}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                className={`${FIELD} resize-y font-mono text-[12.5px] leading-relaxed`}
              />
            </label>
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setDraft(null)}>
              {t.skillsCancel}
            </Button>
            <Button size="sm" variant="primary" disabled={!canSave || saving} onClick={() => void save()}>
              {t.skillsSave}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function SkillCard({
  skill,
  t,
  onToggle,
  onView,
  onUse,
  onEdit,
  onDelete,
}: {
  skill: SkillSummary;
  t: Record<string, string>;
  onToggle: () => void;
  onView: () => void;
  onUse: () => void;
  onEdit: () => void;
  onDelete?: () => void;
}) {
  const title = skillTitle(skill, t);
  return (
    <div className={`flex flex-col rounded-lg border border-line bg-surface p-3.5 transition-opacity ${skill.enabled ? "" : "opacity-60"}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <code dir="ltr" className="font-mono text-[13px] font-semibold text-fg">
              /{skill.name}
            </code>
            {title !== skill.name && <span className="text-[13px] text-fg-muted">{title}</span>}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Badge tone="neutral">{modeLabel(skill.mode, t)}</Badge>
            {skill.allow_mutations === false && <Badge tone="info">{t.skillsReadOnly}</Badge>}
          </div>
        </div>
        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-fg-subtle">
          <input type="checkbox" checked={skill.enabled} onChange={onToggle} aria-label={skill.enabled ? t.skillsEnabled : t.skillsDisabled} />
          {skill.enabled ? t.skillsEnabled : t.skillsDisabled}
        </label>
      </div>
      <p className="mt-2 line-clamp-3 flex-1 text-[12.5px] leading-relaxed text-fg-muted">{skillDescription(skill, t)}</p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <Button size="sm" variant="primary" disabled={!skill.enabled} onClick={onUse} icon={<Play className="h-3 w-3" />}>
          {t.skillsUse}
        </Button>
        <Button size="sm" variant="subtle" onClick={onView}>
          {t.skillsView}
        </Button>
        <Button size="sm" variant="subtle" onClick={onEdit}>
          {skill.editable ? t.skillsEdit : t.skillsDuplicate}
        </Button>
        {onDelete && (
          <Button size="sm" variant="subtle" onClick={onDelete} icon={<Trash2 className="h-3 w-3" />} className="ms-auto text-danger">
            {t.skillsDelete}
          </Button>
        )}
      </div>
    </div>
  );
}

export function Modal({
  children,
  onClose,
  closeLabel,
  wide = false,
}: {
  children: ReactNode;
  onClose: () => void;
  closeLabel: string;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className={`relative max-h-[92vh] w-full overflow-auto rounded-xl border border-line bg-surface p-5 shadow-2xl ${wide ? "max-w-3xl" : "max-w-2xl"}`}
      >
        <IconButton label={closeLabel} onClick={onClose} className="absolute end-3 top-3">
          <X className="h-4 w-4" />
        </IconButton>
        {children}
      </div>
    </div>
  );
}
