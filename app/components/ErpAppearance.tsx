import { useEffect, useRef, useState } from "react";
import { AppearanceStudioPanel } from "./AppearanceStudioPanel";
import {
  appearanceTarget,
  emptyAppearance,
  DEFAULT_APPEARANCE_CONFIG,
  groups,
  themeCss,
  validAppearance,
  type Appearance,
  type Colors,
  type Mode,
} from "../lib/erp-appearance";
type Props = {
  saved: Appearance | null;
  mode: Mode;
  path: string;
  canEdit: boolean;
  onAppliedChange?: (appearance: Appearance) => void;
  t: (key: string) => string;
};
export function ErpAppearance({ saved, mode, path, canEdit, onAppliedChange, t }: Props) {
  const initial = saved || emptyAppearance;
  const [current, setCurrent] = useState(initial),
    [draft, setDraft] = useState<Appearance | null>(null),
    [key, setKey] = useState("menu"),
    [picked, setPicked] = useState(""),
    [picking, setPicking] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const saving = useRef(false);
  const appliedCallback = useRef(onAppliedChange);
  useEffect(() => {
    appliedCallback.current = onAppliedChange;
  }, [onAppliedChange]);
  useEffect(() => {
    setCurrent(saved || emptyAppearance);
  }, [saved]);
  const applied = draft || current;
  useEffect(() => {
    appliedCallback.current?.(applied);
  }, [applied]);
  const hasItems = Object.keys(applied.light)
    .concat(Object.keys(applied.dark))
    .some((k) => k.startsWith("field:") || k.startsWith("item:"));
  useEffect(() => {
    if (!hasItems && !picking) return;
    const shell = document.querySelector(".j-shell");
    if (!shell) return;
    function mark(node: Element) {
      for (const el of [
        node,
        ...node.querySelectorAll(
          "input,select,textarea,a,summary,button,[role=tab]",
        ),
      ]) {
        if (!el.matches("input,select,textarea,a,summary,button,[role=tab]"))
          continue;
        const target = appearanceTarget(el, path);
        if (target) el.setAttribute("data-erp-style", target.key);
      }
    }
    mark(shell);
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        for (const n of change.addedNodes) if (n instanceof Element) mark(n);
      }
    });
    observer.observe(shell, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [path, hasItems, picking]);
  useEffect(() => {
    if (!picking) return;
    function finish() {
      setPicking(false);
      dialog.current?.showModal();
    }
    function select(e: MouseEvent) {
      if (
        !(e.target instanceof Element) ||
        e.target.closest("[data-appearance-editor]")
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const target = appearanceTarget(e.target, path);
      if (!target) return;
      setKey(target.key);
      setPicked(target.name);
      finish();
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") finish();
    }
    document.addEventListener("click", select, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("click", select, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [picking, path]);
  useEffect(() => {
    if (!canEdit) return;
    window.addEventListener("erp-open-appearance-studio", open);
    return () => window.removeEventListener("erp-open-appearance-studio", open);

    function open() {
      if (dialog.current?.open || saving.current) return;
      setDraft(current);
      setPicked("");
      setKey("menu");
      setError("");
      dialog.current?.showModal();
    }
  }, [canEdit, current]);
  function close() {
    dialog.current?.close();
    setDraft(null);
    setPicking(false);
  }
  function setColors(next: Colors) {
    if (!draft) return;
    const colors = { ...draft[mode] };
    if (Object.values(next).some(Boolean))
      colors[key] = Object.fromEntries(
        Object.entries(next).filter(([, v]) => v),
      );
    else delete colors[key];
    setDraft({ ...draft, [mode]: colors });
  }
  async function save(next: Appearance) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/erp-appearance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      const data = await res.json() as {appearance?:unknown;error?:string};
      if (!res.ok || !validAppearance(data.appearance))
        throw Error(data.error || "Could not save settings.");
      setCurrent(data.appearance);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save settings.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const values = draft?.[mode][key] || {},
    defaults =
      mode === "dark"
        ? { background: "#18253a", text: "#e8eef7", border: "#445570" }
        : { background: "#ffffff", text: "#22354d", border: "#c2cfde" };
  return (
    <>
      <style>{themeCss(applied)}</style>
      {picking && (
        <div data-appearance-editor="" className="appearance-pick-note">
          {t("Select a menu item or a form field.")}{" "}
          <button
            onClick={() => {
              setPicking(false);
              dialog.current?.showModal();
            }}
          >
            {t("Cancel")}
          </button>
        </div>
      )}
      {canEdit && (
        <dialog
          data-appearance-editor=""
          className="appearance-dialog appearance-dialog--studio"
          ref={dialog}
          aria-label={t("Appearance & Display Studio")}
          onCancel={(e) => {
            e.preventDefault();
            if (!saving.current) close();
          }}
        >
          <h2>{t("Appearance & Display Studio")}</h2>
          <fieldset disabled={busy}>
            <AppearanceStudioPanel
              config={draft?.studio ?? current.studio ?? DEFAULT_APPEARANCE_CONFIG}
              mode={mode} t={t}
              onChange={studio => setDraft(previous => ({ ...(previous || current), studio }))}
            />
            <details className="appearance-dialog-advanced">
              <summary>{t("Menu and field appearance")}</summary>
            <label>
              {t("Mode")}
              <select
                value={mode}
                onChange={(e) => changeMode(e.target.value as Mode)}
              >
                <option value="light">{t("Normal")}</option>
                <option value="dark">{t("Dark")}</option>
              </select>
            </label>
            <label>
              {t("Apply colors to")}
              <select
                value={key}
                onChange={(e) => {
                  setKey(e.target.value);
                  setPicked("");
                }}
              >
                {Object.entries(groups).map(([k, v]) => (
                  <option key={k} value={k}>
                    {t(v)}
                  </option>
                ))}
                {Array.from(new Set([key, ...Object.keys(draft?.[mode] || {})]))
                  .filter((k) => !Object.hasOwn(groups, k))
                  .map((k) => (
                    <option key={k} value={k}>
                      {k === key && picked
                        ? picked
                        : k
                            .split("#")
                            .at(-1)!
                            .replace(/^(item|field):/, "")
                            .slice(0, 65)}
                    </option>
                  ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => {
                dialog.current?.close();
                setPicking(true);
              }}
            >
              {t("Pick a menu or field on this page")}
            </button>
            <div className="appearance-colors">
              {(["background", "text", "border"] as const).map((prop, i) => (
                <div key={prop}>
                  <label>
                    {t(["Background color", "Text color", "Border color"][i])}
                    <input
                      type="color"
                      value={values[prop] || defaults[prop]}
                      onInput={e=>setColors({...values,[prop]:e.currentTarget.value})}
                      onChange={(e) =>
                        setColors({ ...values, [prop]: e.target.value })
                      }
                    />
                  </label>
                  <input aria-label={t(["Background color","Text color","Border color"][i])+" HEX"} className="appearance-hex" type="text" maxLength={7}
                    key={key+mode+(values[prop]||defaults[prop])}
                    defaultValue={values[prop]||defaults[prop]}
                    onChange={e=>{const v=e.currentTarget.value;if(/^#[0-9a-f]{6}$/i.test(v))setColors({...values,[prop]:v});}}
                    onBlur={e=>{e.currentTarget.value=values[prop]||defaults[prop];}}/>
                  <button
                    type="button"
                    disabled={!values[prop]}
                    onClick={() => setColors({ ...values, [prop]: undefined })}
                  >
                    {t("Reset")}
                  </button>
                </div>
              ))}
            </div>
            <output
              style={{
                backgroundColor: values.background || defaults.background,
                color: values.text || defaults.text,
                borderColor: values.border || defaults.border,
              }}
            >
              {picked || t(groups[key as keyof typeof groups] || "Preview")}
            </output>
            </details>
          </fieldset>
          {error && <p role="alert">{t(error)}</p>}
          <footer>
            <button disabled={busy} onClick={close}>
              {t("Cancel")}
            </button>
            <button type="button" disabled={busy || !draft} onClick={() => {
              // Reset visual overrides and placements without changing unrelated Help visibility.
              const next = { ...current, light: {}, dark: {}, studio: DEFAULT_APPEARANCE_CONFIG };
              setDraft(next);
              void save(next);
            }}>
              {t("Restore Defaults")}
            </button>
            <button type="button" disabled={busy || !draft} onClick={() => { if (draft) void save(draft); }}>
              {busy ? t("Saving…") : t("Save settings")}
            </button>
          </footer>
        </dialog>
      )}
    </>
  );
}

  function changeMode(next: Mode) {
    try {
      localStorage.setItem("jupiter-dashboard-theme", next);
    } catch {}
    window.dispatchEvent(new Event("jupiter-theme-change"));
  }

export function AppearanceModeToggle({mode,t}: Pick<Props,"mode"|"t">) {
  return (
      <div className="erp-theme-tools" data-appearance-editor="" data-menu-key="appearance-mode">
        <button
          type="button"
          aria-label={t(
            mode === "dark" ? "Switch to Normal mode" : "Switch to Dark mode",
          )}
          title={t(
            mode === "dark" ? "Switch to Normal mode" : "Switch to Dark mode",
          )}
          onClick={() => changeMode(mode === "dark" ? "light" : "dark")}
        >
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {mode === "dark" ? <>
              <circle cx="12" cy="12" r="4"/>
              <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>
            </> : <path d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z"/>}
          </svg>
        </button>

      </div>
  );
}
