import { useState } from "react";
import { Link, useLoaderData, type LoaderFunctionArgs } from "react-router";
import { hasPermission } from "../lib/auth.server";
import {
  importAccess,
  importFailure,
  importRouters,
} from "../lib/client-import.server";
import {
  chunkSize,
  importFields,
  mappedRow,
  normalizeRow,
  suggestMapping,
  type Field,
  type ImportRow,
  type Table,
} from "../lib/client-import";
import "./customers.bulk-import.css";

export async function loader({ context, request }: LoaderFunctionArgs) {
  try {
    const access = await importAccess(context.cloudflare.env, request);
    return {
      settings: access.settings,
      admin: access.head,
      wizard: access.wizard,
      canCommit: hasPermission(access.staff, "customers.create"),
      routers: await importRouters(access),
    };
  } catch (error) {
    throw importFailure(error);
  }
}

type Decision = "create" | "update" | "skip" | "review";
type Entry = {
  line: number;
  value: ImportRow;
  decision: Decision;
  issues: string[];
  match_ref?: number;
};
type Receipt = { rows: { decision: Decision; issues: string[]; match_ref?: number }[] };
async function send<T>(payload: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/customers-bulk-preview", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const detail =
      data && typeof data === "object" && "error" in data ? data.error : null;
    throw Error(
      typeof detail === "string"
        ? detail
        : "Could not reach the import service. Try again.",
    );
  }
  return data as T;
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Import interrupted. Try again.";
const labels = {
  create: "Create",
  update: "Update",
  skip: "Skip",
  review: "Needs review",
};
const fields = Object.keys(importFields) as Field[];

export default function CustomerBulkImport() {
  const initial = useLoaderData<typeof loader>();
  const [settings, setSettings] = useState(initial.settings);
  const [wizard, setWizard] = useState(initial.wizard);
  const [draftPdf, setDraftPdf] = useState(!!settings.pdf_enabled);
  const [draftLimit, setDraftLimit] = useState(
    String(settings.max_bulk_import_rows),
  );
  const [draftMode, setDraftMode] = useState(settings.duplicate_mode);
  const [router, setRouter] = useState("");
  const [fileName, setFileName] = useState("");
  const [table, setTable] = useState<Table | null>(null);
  const [mapping, setMapping] = useState<(Field | "")[]>([]);
  const [editRow, setEditRow] = useState(0);
  const [preview, setPreview] = useState<Entry[]>([]);
  const [job, setJob] = useState("");
  const [completed, setCompleted] = useState(0);
  const [counts, setCounts] = useState({
    create: 0,
    update: 0,
    skip: 0,
    review: 0,
  });
  const [started, setStarted] = useState(false);
  const [done, setDone] = useState(false);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [fileKey, setFileKey] = useState(0);
  const formats = [
    "csv",
    "xls",
    "xlsx",
    ...(settings.pdf_enabled ? ["pdf"] : []),
    ...(wizard ? ["rsc"] : []),
  ];
  const format = fileName.split(".").pop()?.toLowerCase();
  const valid = preview.filter(
    (entry) => entry.decision === "create" || entry.decision === "update",
  );
  const locked = busy || (started && !done);
  function clearReview() {
    setPreview([]);
    setPage(0);
    setCompleted(0);
    setJob("");
    setStarted(false);
    setDone(false);
    setCounts({ create: 0, update: 0, skip: 0, review: 0 });
    setStatus("");
    setError("");
  }
  function resetFile() {
    setEditRow(0);
    clearReview();
    setFileName("");
    setTable(null);
    setMapping([]);
    setFileKey((x) => x + 1);
  }
  async function selectFile(file?: File) {
    setEditRow(0);
    clearReview();
    setTable(null);
    setMapping([]);
    setFileName(file?.name || "");
    if (!file) return;
    setBusy(true);
    try {
      const { readImportFile } =
        await import("../lib/client-import-files.client");
      const data = await readImportFile(
        file,
        settings.max_bulk_import_rows,
        !!settings.pdf_enabled,
        wizard,
      );
      setTable(data);
      setMapping(suggestMapping(data.headers));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function saveSettings() {
    setBusy(true);
    setError("");
    try {
      const options = {
        pdf_enabled: draftPdf,
        max_bulk_import_rows: Number(draftLimit),
        duplicate_mode: draftMode,
      };
      await send({
        operation: "settings",
        revision: settings.revision,
        ...options,
      });
      setSettings({
        ...options,
        pdf_enabled: Number(draftPdf),
        revision: settings.revision + 1,
      });
      resetFile();
      setStatus("Import settings saved.");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function changeWizard() {
    setBusy(true);
    setError("");
    try {
      await send({ operation: "wizard", enabled: !wizard });
      setWizard(!wizard);
      resetFile();
      setStatus("Import wizard setting saved.");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function editCell(field: Field, value: string) {
    if (!table || !table.rows[editRow]) return;
    const index = mapping.indexOf(field);
    const col = index < 0 ? table.headers.length : index;
    if (index < 0) setMapping([...mapping, field]);
    const rows = [...table.rows];
    rows[editRow] = [...rows[editRow]];
    rows[editRow][col] = value;
    setTable({
      headers:
        index < 0 ? [...table.headers, importFields[field][0]] : table.headers,
      rows,
    });
    clearReview();
  }
  async function checkRows() {
    if (!table) return;
    clearReview();
    setBusy(true);
    try {
      const seen = new Set<string>();
      const names = new Set<string>();
      const entries = table.rows.map((cells, i): Entry => {
        const { row, issues } = normalizeRow(mappedRow(cells, mapping));
        return { line:i+2,value:row,decision:issues.length?"review":"create",issues };
      });
      const candidates = entries.filter((e) => e.decision === "create");
      const id = crypto.randomUUID();
      const matched = new Set<number>();
      for (let offset = 0; offset < candidates.length; offset += chunkSize) {
        const batch = candidates.slice(offset, offset + chunkSize);
        const res = await send<Receipt>({
          operation: "preview",
          job_id: id,
          router_id: router || null,
          format,
          total: candidates.length,
          offset,
          revision: settings.revision,
          rows: batch.map((e) => e.value),
        });
        if (res.rows.length !== batch.length)
          throw Error("Incomplete preview response.");
        batch.forEach((entry, i) => {
          const {decision,issues,match_ref}=res.rows[i];
          if(decision!=="update" && decision!=="create"){
            Object.assign(entry,{decision,issues});
            return;
          }
          if(decision==="update" && (!Number.isSafeInteger(match_ref) || Number(match_ref)<=0)){
            Object.assign(entry,{decision:"review",issues:["Preview the client again before importing."]});
            return;
          }
          const keys=[entry.value.client_code,entry.value.username,entry.value.legacy_client_code].filter((k):k is string=>!!k).map(k=>k.toLowerCase());
          const name=entry.value.name?.toLowerCase();
          if(keys.some(key=>seen.has(key)) || (typeof match_ref==="number" && matched.has(match_ref))){
            Object.assign(entry,{decision:"skip",issues:["Duplicate client in file"]});
            return;
          }
          if(!keys.length && name && names.has(name)){
            Object.assign(entry,{decision:settings.duplicate_mode==="skip"?"skip":"review",issues:["Repeated client name. Supply a customer code or PPPoE ID to distinguish clients."]});
            return;
          }
          keys.forEach(key=>seen.add(key));
          if(name)names.add(name);
          if(typeof match_ref==="number")matched.add(match_ref);
          Object.assign(entry,{decision,issues,match_ref});
        });
        setStatus(
          "Checked " +
            (offset + batch.length) +
            " of " +
            candidates.length +
            " eligible rows.",
        );
      }
      setJob(id);
      setPreview(entries);
      setStatus("Preview complete.");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function commit() {
    if (busy || !valid.length || done) return;
    setBusy(true);
    setStarted(true);
    setError("");
    let offset = completed;
    const totals = { ...counts };
    try {
      while (offset < valid.length) {
        const batch = valid.slice(offset, offset + chunkSize);
        const result = await send<Receipt>({
          operation: "commit",
          job_id: job,
          router_id: router || null,
          format,
          revision: settings.revision,
          total: valid.length,
          offset,
          rows: batch.map(e=>({...e.value,expected_decision:e.decision,...(e.decision==="update"?{expected_match_ref:e.match_ref}:{})})),
        });
        if (result.rows.length !== batch.length)
          throw Error("Incomplete import receipt. Resume to retrieve it.");
        for (const row of result.rows) totals[row.decision]++;
        offset += batch.length;
        setCounts({ ...totals });
        setCompleted(offset);
      }
      setDone(true);
      setStatus("Import complete.");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="bulk-client">
      <Link to="/customers">Client list</Link>
      <h1>Client bulk import</h1>
      {initial.admin && (
        <details className="bulk-box">
          <summary>Import settings</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveSettings();
            }}
          >
            <fieldset disabled={locked}>
              <label>
                <input
                  type="checkbox"
                  checked={draftPdf}
                  onChange={(e) => setDraftPdf(e.target.checked)}
                />{" "}
                Enable text-based PDF import
              </label>
              <label>
                Maximum rows per file{" "}
                <input
                  type="number"
                  required
                  min="1"
                  max="100000"
                  value={draftLimit}
                  onChange={(e) => setDraftLimit(e.target.value)}
                />
              </label>
              <label>
                Duplicate mode{" "}
                <select
                  value={draftMode}
                  onChange={(e) =>
                    setDraftMode(e.target.value as typeof draftMode)
                  }
                >
                  <option value="skip">Skip Duplicates</option>
                  <option value="update">Update Existing</option>
                </select>
              </label>
              <button type="submit">Save import settings</button>
            </fieldset>
          </form>
          <label>
            <input
              type="checkbox"
              disabled={locked}
              checked={wizard}
              onChange={() => void changeWizard()}
            />{" "}
            Enable migration wizard and client writes
          </label>
        </details>
      )}
      <section className="bulk-box">
        <h2>Source file</h2>
        <p>
          Choose {formats.map((s) => s.toUpperCase()).join(", ")}. Limit{" "}
          {settings.max_bulk_import_rows.toLocaleString()} rows.{" "}
          <a
            download="client-import-template.csv"
            href={
              "data:text/csv;charset=utf-8," +
              encodeURIComponent(
                "PPPoE ID,Client Name,Customer Code,Legacy Client Code,Mobile,Package,Expiry Date\r\n",
              )
            }
          >
            Download CSV template
          </a>
        </p>
        <input
          key={fileKey}
          aria-label="Source file"
          type="file"
          disabled={locked}
          accept={formats.map((s) => "." + s).join(",")}
          onChange={(e) => void selectFile(e.target.files?.[0])}
        />
        <label>
          Destination{" "}
          <select
            disabled={locked}
            value={router}
            onChange={(e) => {
              setRouter(e.target.value);
              clearReview();
            }}
          >
            <option value="">
              {initial.admin ? "Main ISP" : "Select a service router"}
            </option>
            {initial.routers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.branch_id != null ? " · Branch " + r.branch_id : ""}
                {r.pop_id != null ? " · POP " + r.pop_id : ""}
              </option>
            ))}
          </select>
        </label>
      </section>
      {table && (
        <section className="bulk-box">
          <h2>Column mapping</h2>
          <p>
            {fileName} · {table.rows.length.toLocaleString()} rows. Map a PPPoE
            ID or client name. Zone, speed and outstanding balance are retained
            as source details.
          </p>
          <p>Legacy Client Code: আগে যুক্ত করা পুরোনো কোডটি হুবহু দিন। Keep leading zeros; this import never creates or changes payment identifiers.</p>
          <div className="bulk-scroll" tabIndex={0} aria-label="Column mapping table">
            <table>
              <thead>
                <tr>
                  <th>File column</th>
                  <th>First value</th>
                  <th>Client field</th>
                </tr>
              </thead>
              <tbody>
                {table.headers.map((h, i) => (
                  <tr key={i}>
                    <th>{h || "Column " + (i + 1)}</th>
                    <td>{table.rows[0]?.[i]}</td>
                    <td>
                      <select
                        aria-label={"Map " + (h || "column " + (i + 1))}
                        value={mapping[i]}
                        disabled={locked}
                        onChange={(e) => {
                          const value = e.target.value as Field | "";
                          setMapping((current) =>
                            current.map((v, j) => (j === i ? value : v)),
                          );
                          clearReview();
                        }}
                      >
                        <option value="">Ignore column</option>
                        {fields.map((f) => (
                          <option
                            key={f}
                            value={f}
                            disabled={mapping.includes(f) && mapping[i] !== f}
                          >
                            {importFields[f][0]}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            disabled={
              locked ||
              (!mapping.includes("username") && !mapping.includes("name")) ||
              (!router && !initial.admin) ||
              done
            }
            onClick={() => void checkRows()}
          >
            Check duplicates and preview
          </button>
          {wizard && (
            <details>
              <summary>Edit a source row</summary>
              <fieldset disabled={locked || done}>
                <label>
                  Source row{" "}
                  <input
                    type="number"
                    min={2}
                    max={table.rows.length + 1}
                    value={editRow + 2}
                    onChange={(e) =>
                      setEditRow(
                        Math.max(
                          0,
                          Math.min(
                            table.rows.length - 1,
                            Number(e.target.value) - 2,
                          ),
                        ),
                      )
                    }
                  />
                </label>
                {(
                  [
                    "username",
                    "client_code",
                    "legacy_client_code",
                    "name",
                    "phone",
                    "package_id",
                  ] as const
                ).map((field) => (
                  <label key={field}>
                    {importFields[field][0]}
                    <input
                      value={
                        table.rows[editRow]?.[mapping.indexOf(field)] || ""
                      }
                      onChange={(e) => editCell(field, e.target.value)}
                    />
                  </label>
                ))}
              </fieldset>
            </details>
          )}
        </section>
      )}
      {!!preview.length && (
        <section className="bulk-box">
          <h2>Import preview</h2>
          <p>Legacy Client Code matches only a previously linked client. Unknown codes need review; this import does not create or change payment identifiers.</p>
          <p>
            {valid.length} ready ·{" "}
            {preview.filter((e) => e.decision === "skip").length} skipped ·{" "}
            {preview.filter((e) => e.decision === "review").length} need review
          </p>
          <div className="bulk-scroll" tabIndex={0} aria-label="Import preview table">
            <table>
              <thead>
                <tr>
                  <th>Source row</th>
                  <th>PPPoE ID</th>
                  <th>Client name</th>
                  <th>Customer code</th>
                  <th>Legacy Client Code</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {preview.slice(page * 50, (page + 1) * 50).map((e) => (
                  <tr key={e.line}>
                    <td>{e.line}</td>
                    <td className="bulk-identifier">{e.value.username}</td>
                    <td>{e.value.name}</td>
                    <td className="bulk-identifier">{e.value.client_code}</td>
                    <td className="bulk-identifier">{e.value.legacy_client_code}</td>
                    <td>
                      {labels[e.decision]} {e.issues.join(" ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.length > 50 && (
            <nav aria-label="Preview pages">
              <button disabled={!page} onClick={() => setPage(page - 1)}>
                Previous
              </button>{" "}
              Page {page + 1} of {Math.ceil(preview.length / 50)}{" "}
              <button
                disabled={(page + 1) * 50 >= preview.length}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </nav>
          )}
          {wizard && initial.canCommit && (
            <button
              disabled={busy || done || !valid.length}
              onClick={() => void commit()}
            >
              {started && !done ? "Resume import" : "Import ready rows"}
            </button>
          )}
          {!started && !busy && (
            <button type="button" onClick={resetFile}>
              Cancel Preview
            </button>
          )}
          {started && (
            <p>
              {completed} of {valid.length} processed · {counts.create} created
              · {counts.update} updated · {counts.skip} skipped ·{" "}
              {counts.review} need review
            </p>
          )}
          {started && !busy && (
            <button onClick={resetFile}>
              {done ? "Choose another file" : "End this import"}
            </button>
          )}
        </section>
      )}
      <p role="status" aria-live="polite">
        {status}
      </p>
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
