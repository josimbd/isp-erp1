import {useLocalSettingsControls} from "./StudioWorkspace";
import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import {
  conditionSources,
  customKinds,
  displayOnly,
  validSections,
  type SectionDefinition,
  essential,
  validateLayout,
  type EntryField,
  type EntryLayout,
  type EntryRule,
  type EntrySection,
} from "../lib/customer-entry";
import { useUiLanguage } from "../lib/use-ui-language";

function EntrySettingsPanel({
  layout,
  used,
}: {
  layout: EntryLayout;
  used: string[];
}) {
  const { t } = useUiLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<EntryField[]>([]);
  const [sections, setSections] = useState<SectionDefinition[]>([]);
  const [editingSection, setEditingSection] = useState(false);
  const sectionName = useRef<HTMLInputElement>(null);
  const [revision, setRevision] = useState(0);
  const [section, setSection] = useState<EntrySection>("identity");
  const [id, setId] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const fetcher = useFetcher<{ saved?: boolean; error?: string }>();
  const previousResult = useRef(fetcher.data);
  const field = draft.find((f) => f.id === id);
  const group = draft.filter((f) => f.section === section);
  const selectedSection = sections.find((item) => item.id === section);
  const sectionIndex = sections.findIndex((item) => item.id === section);
  const sectionOptions = sections.map((item) => (
    <option key={item.id} value={item.id}>
      {t(item.label) || t("New section")}
    </option>
  ));
  function chooseSection(next: EntrySection) {
    setSection(next);
    setId(draft.find((f) => f.section === next)?.id || "");
    setEditingSection(false);
    setMessage("");
  }
  function addSection() {
    const next: EntrySection = `section_${crypto.randomUUID()}`;
    setSections((items) => [...items, { id: next, label: "" }]);
    chooseSection(next);
    setEditingSection(true);
  }
  useEffect(() => {
    if (editingSection) sectionName.current?.focus();
  }, [editingSection, section]);
  function moveSection(delta: number) {
    const target = sectionIndex + delta;
    if (target < 0 || target >= sections.length) return;
    const reordered = sections.slice();
    [reordered[target], reordered[sectionIndex]] = [
      reordered[sectionIndex],
      reordered[target],
    ];
    setSections(reordered);
  }
  function removeSection() {
    if (group.length || sections.length === 1) return;
    const remaining = sections.filter((item) => item.id !== section);
    setSections(remaining);
    chooseSection(remaining[Math.min(sectionIndex, remaining.length - 1)].id);
  }
  function open() {
    setDraft(layout.fields.map((f) => ({ ...f })));
    setRevision(layout.revision);
    setMessage("");
    setSections(layout.sections.map((item) => ({ ...item })));
    setEditingSection(false);
    setSection(layout.sections[0].id);
    setId(
      layout.fields.find((f) => f.section === layout.sections[0].id)?.id || "",
    );
    dialog.current?.showModal();
  }
  useEffect(() => {
    if (
      !saving ||
      fetcher.state !== "idle" ||
      !fetcher.data ||
      fetcher.data === previousResult.current
    )
      return;
    setSaving(false);
    if (fetcher.data.saved) dialog.current?.close();
    else setMessage(fetcher.data.error || "Could not save settings.");
  }, [fetcher.state, fetcher.data, saving]);
  function patch(update: Partial<EntryField>) {
    setDraft((d) => d.map((f) => (f.id === id ? { ...f, ...update } : f)));
    setMessage("");
  }
  function move(n: number) {
    const neighbor = group[group.findIndex((f) => f.id === id) + n];
    if (!neighbor || !field) return;
    setDraft((d) =>
      d.map((f) => (f.id === id ? neighbor : f.id === neighbor.id ? field : f)),
    );
  }
  function add() {
    const f: EntryField = {
      id: "custom_" + crypto.randomUUID(),
      label: "",
      section,
      kind: "text",
      hidden: false,
      rule: "optional",
      source: "",
      equals: "",
    };
    setDraft((d) => [...d, f]);
    setId(f.id);
    setMessage("");
  }
  function save() {
    const fields = draft.map((f) => ({
      ...f,
      label: f.label.trim(),
      equals: f.equals.trim(),
    }));
    const namedSections = sections.map((item) => ({
      ...item,
      label: item.label.trim(),
    }));
    if (!validSections(namedSections)) {
      setMessage("Give each section a unique name.");
      return;
    }
    if (!validateLayout(fields, namedSections)) {
      setMessage(
        "Give each field a name and keep fields used by active rules visible.",
      );
      return;
    }
    previousResult.current = fetcher.data;
    setSaving(true);
    setMessage("");
    fetcher.submit(
      {
        intent: "entry-layout",
        layout: JSON.stringify({ revision, fields, sections: namedSections }),
      },
      { method: "post" },
    );
  }
  return (
    <>
      <button type="button" className="entry-settings-button" onClick={open}>
        ⚙ {t("Field settings")}
      </button>
      <dialog
        ref={dialog}
        className="entry-settings-dialog"
        aria-label={t("Field settings")}
      >
        <header>
          <h2>{t("Field settings")}</h2>
          <button
            aria-label={t("Close")}
            type="button"
            onClick={() => dialog.current?.close()}
          >
            ×
          </button>
        </header>
        <fieldset disabled={saving}>
          <div className="entry-section-picker">
            <label>
              {t("Section")}
              <select
                value={section}
                onChange={(e) => chooseSection(e.target.value as EntrySection)}
              >
                {sectionOptions}
              </select>
            </label>
            <button
              type="button"
              className="entry-add-section"
              onClick={addSection}
            >
              ＋ {t("Add section")}
            </button>
            <button
              type="button"
              aria-expanded={editingSection}
              onClick={() => setEditingSection(!editingSection)}
            >
              {t("Edit section")}
            </button>
          </div>
          {editingSection && selectedSection && (
            <div className="entry-section-edit">
              <label>
                {t("Section name")}
                <input
                  ref={sectionName}
                  maxLength={80}
                  value={selectedSection.label}
                  onChange={(e) => {
                    const label = e.target.value;
                    setSections((items) =>
                      items.map((item) =>
                        item.id === section ? { ...item, label } : item,
                      ),
                    );
                    setMessage("");
                  }}
                />
              </label>
              <div className="entry-settings-actions">
                <button
                  type="button"
                  disabled={sectionIndex === 0}
                  onClick={() => moveSection(-1)}
                >
                  ↑ {t("Move section up")}
                </button>
                <button
                  type="button"
                  disabled={sectionIndex === sections.length - 1}
                  onClick={() => moveSection(1)}
                >
                  ↓ {t("Move section down")}
                </button>
                <button
                  type="button"
                  disabled={group.length > 0 || sections.length === 1}
                  onClick={removeSection}
                >
                  {t("Remove section")}
                </button>
              </div>
              {group.length > 0 && (
                <small>
                  {t("Move or remove its fields before removing this section.")}
                </small>
              )}
            </div>
          )}
          <div className="entry-settings-columns">
            <div>
              <label>
                {t("Fields")}
                <select
                  size={10}
                  value={id}
                  onChange={(e) => setId(e.target.value)}
                >
                  {group.map((f) => (
                    <option value={f.id} key={f.id}>
                      {f.hidden ? "— " : ""}
                      {t(f.label) || t("New field")}
                      {f.rule === "required" ? " *" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <div className="entry-settings-actions">
                <button type="button" onClick={add}>
                  {t("Add field")}
                </button>
                <button
                  type="button"
                  disabled={!field || group[0] === field}
                  onClick={() => move(-1)}
                >
                  ↑ {t("Up")}
                </button>
                <button
                  type="button"
                  disabled={!field || group.at(-1) === field}
                  onClick={() => move(1)}
                >
                  ↓ {t("Down")}
                </button>
              </div>
            </div>
            {field && (
              <div className="entry-field-properties">
                <strong>{t(field.label) || t("New field")}</strong>
                <label>
                  {t("Field name")}
                  <input
                    maxLength={80}
                    value={field.label}
                    onChange={(e) => patch({ label: e.target.value })}
                  />
                </label>
                {field.kind !== "standard" && (
                  <label>
                    {t("Field type")}
                    <select
                      disabled={used.includes(id)}
                      value={field.kind}
                      onChange={(e) =>
                        patch({ kind: e.target.value as EntryField["kind"] })
                      }
                    >
                      {customKinds.map((kind) => (
                        <option key={kind} value={kind}>
                          {t(kind)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  {t("Move to section")}
                  <select
                    value={field.section}
                    onChange={(e) => {
                      const next = e.target.value as EntrySection;
                      patch({ section: next });
                      setSection(next);
                    }}
                  >
                    {sectionOptions}
                  </select>
                </label>
                <label>
                  {t("Field rule")}
                  <select
                    disabled={essential.has(id) || displayOnly.has(id)}
                    value={field.rule}
                    onChange={(e) =>
                      patch({
                        rule: e.target.value as EntryRule,
                        source:
                          id === "protocol_type"
                            ? "connection_type"
                            : "protocol_type",
                        equals: id === "protocol_type" ? "" : "pppoe",
                      })
                    }
                  >
                    {["optional", "required", "when"].map((k) => (
                      <option key={k} value={k}>
                        {t(
                          k === "when"
                            ? "Required when"
                            : k === "required"
                              ? "Required"
                              : "Optional",
                        )}
                      </option>
                    ))}
                  </select>
                </label>
                {field.rule === "when" && (
                  <>
                    <label>
                      {t("Depends on")}
                      <select
                        value={field.source}
                        onChange={(e) => patch({ source: e.target.value })}
                      >
                        {conditionSources
                          .filter((k) => k !== id)
                          .map((k) => (
                            <option key={k} value={k}>
                              {t(draft.find((f) => f.id === k)?.label || k)}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      {t("Equals")}
                      <input
                        maxLength={100}
                        value={field.equals}
                        onChange={(e) => patch({ equals: e.target.value })}
                      />
                    </label>
                  </>
                )}
                <label className="entry-check">
                  <input
                    type="checkbox"
                    checked={!field.hidden}
                    disabled={essential.has(id) || used.includes(id)}
                    onChange={(e) => patch({ hidden: !e.target.checked })}
                  />
                  {t("Show on form")}
                </label>
                {used.includes(id) && (
                  <small>
                    {t(
                      "Clear saved customer values before removing this field.",
                    )}
                  </small>
                )}
                {field.kind !== "standard" && (
                  <button
                    type="button"
                    disabled={used.includes(id)}
                    onClick={() => {
                      setDraft((d) => d.filter((f) => f.id !== id));
                      setId(group.find((f) => f.id !== id)?.id || "");
                    }}
                  >
                    {t("Remove field")}
                  </button>
                )}
              </div>
            )}
          </div>
        </fieldset>
        {message && <p role="alert">{t(message)}</p>}
        <footer>
          <button type="button" onClick={() => dialog.current?.close()}>
            {t("Cancel")}
          </button>
          <button type="button" disabled={saving} onClick={save}>
            {t("Save settings")}
          </button>
        </footer>
      </dialog>
    </>
  );
}

export function CustomerEntrySettings(props:Parameters<typeof EntrySettingsPanel>[0]){return useLocalSettingsControls()?<EntrySettingsPanel {...props}/>:null;}
