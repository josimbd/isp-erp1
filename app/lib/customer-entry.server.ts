import {customerValues,countValues,dependencyMessage} from "./studio-dependencies.server";
import {entryValueTable} from "./customer-entry-storage";
import {
  initialFields,
  initialSections,
  validSections,
  validateLayout,
  type EntryLayout,
} from "./customer-entry";

export async function readEntryLayout(db: D1Database): Promise<EntryLayout> {
  const row = await db
    .prepare(
      "SELECT revision,fields,sections FROM customer_entry_layout WHERE id=1",
    )
    .first<{ revision: number; fields: string; sections: string | null }>();
  if (!row) throw new Error("Customer form settings unavailable");
  const sections =
    row.sections === null ? initialSections : JSON.parse(row.sections);
  if (!validSections(sections))
    throw new Error("Invalid saved customer form sections");
  if (row.revision === 0 && row.fields === "[]")
    return { revision: 0, sections, fields: initialFields };
  const fields: unknown = JSON.parse(row.fields);
  if (!validateLayout(fields, sections))
    throw new Error("Invalid saved customer form settings");
  return { revision: row.revision, sections, fields };
}
export async function saveEntryLayout(db: D1Database, raw: string) {
  let change: Partial<EntryLayout>;
  try {
    change = JSON.parse(raw);
  } catch {
    return { error: "Invalid form settings." };
  }
  if (
    !change ||
    typeof change.revision !== "number" ||
    !Number.isSafeInteger(change.revision) ||
    !validSections(change.sections) ||
    !validateLayout(change.fields, change.sections)
  )
    return {
      error:
        "Check field rules and dependencies. A visible field must have its prerequisite fields available.",
    };
  const existing=await readEntryLayout(db);
  const nextFields=new Map(change.fields.map(f=>[f.id,f] as const));
  // Removing a field, hiding a visible field or changing its type can make stored values inaccessible.
  const affected=existing.fields.filter(field=>{
    if(field.kind==="standard")return false;
    const next=nextFields.get(field.id);
    return !next||(!field.hidden&&next.hidden)||field.kind!==next.kind;
  }).map(field=>field.id);
  const q=affected.length?customerValues(await entryValueTable(db),affected):null;
  const blocked=async()=>{
    const n=q?await countValues(db,q):0;
    return n?{error:dependencyMessage(n)+" This field contains customer data. Transfer or clear its values first.",status:409,count:n}:null;
  };
  const dependency=await blocked();
  if(dependency)return dependency;
  try {
    const result = await db
      .prepare(
        "UPDATE customer_entry_layout SET fields=?,sections=?,revision=revision+1 WHERE id=1 AND revision=?"+(q?" AND NOT EXISTS("+q.sql+")":""),
      )
      .bind(
        JSON.stringify(change.fields),
        JSON.stringify(change.sections),
        change.revision,...(q?.args??[]),
      )
      .run();
    if (!result.meta.changes)
      return await blocked()??{status:409,
        error:
          "Another administrator updated the form. Reopen settings to load the latest version.",
      };
    return { saved: true, revision: change.revision + 1 };
  } catch (error) {
    if (String(error).includes("field_has_data"))
      return await blocked()??{status:409,
        error:
          "This field contains customer data. Clear its values on the corresponding customer profiles before removing it.",
      };
    throw error;
  }
}
