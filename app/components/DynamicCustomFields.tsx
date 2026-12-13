import { useRef, useState } from "react";
import type { FieldView, Item } from "../services/zeroCodeEngine.server";
import { useUiLanguage } from "../lib/use-ui-language";

function PhotoField({ field, saved }: { field: Item; saved: string }) {
  const { t, language } = useUiLanguage();
  const [value, setValue] = useState<string | undefined>();
  const [error, setError] = useState("");
  const generation = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const image = value ?? saved;
  return (
    <div>
      <label>
        {field[language]}
        {field.spec.required && " *"}
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          required={field.spec.required && !image}
          onChange={async (event) => {
            const element = event.currentTarget,
              file = element.files?.[0],
              sequence = ++generation.current;
            setError("");
            element.setCustomValidity("");
            setValue(undefined);
            if (!file) return;
            element.setCustomValidity(t("studio.photoBusy"));
            try {
              if (
                file.size > 98304 ||
                !["image/png", "image/jpeg", "image/webp"].includes(file.type)
              )
                throw Error();
              const url = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = reject;
                reader.readAsDataURL(file);
              });
              if (sequence === generation.current) {
                setValue(url);
                element.setCustomValidity("");
              }
            } catch {
              if (sequence === generation.current) {
                const msg = t("studio.badPhoto");
                element.setCustomValidity(msg);
                setError(msg);
              }
            }
          }}
        />
      </label>
      <small>{t("studio.limits")}</small>
      {image && (
        <img
          src={image}
          alt={field[language]}
          width={72}
          height={72}
          style={{ objectFit: "contain" }}
        />
      )}
      {image && (
        <button
          type="button"
          onClick={() => {
            generation.current++;
            setValue("");
            setError("");
            if (input.current) {
              input.current.value = "";
              input.current.setCustomValidity("");
            }
          }}
        >
          {t("studio.removePhoto")}
        </button>
      )}
      {value !== undefined && (
        <input type="hidden" name={"studio." + field.id} value={value} />
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

export function DynamicCustomFields({ view }: { view: FieldView }) {
  const { language, t } = useUiLanguage();
  const fields = view.fields.filter((f) => f.enabled === 1 && !f.archived);
  if (!fields.length) return null;
  return (
    <fieldset
      className="ui-fields studio-custom-fields"
      style={{ minWidth: 0 }}
    >
      <legend>{t("studio.field")}</legend>
      <input type="hidden" name="studio._schema" value={view.schema} />
      <input type="hidden" name="studio._version" value={view.version} />
      {fields.map((field) => {
        const current = String(view.values[field.id] ?? "");
        const props = {
          name: "studio." + field.id,
          defaultValue: current,
          required: field.spec.required,
        };
        if (field.spec.type === "photo")
          return <PhotoField key={field.id} field={field} saved={current} />;
        return (
          <label key={field.id} data-erp-style={field.id}>
            {field[language]}
            {field.spec.required && " *"}
            {field.spec.type === "dropdown" ? (
              <select {...props}>
                <option value="">{t("studio.choose")}</option>
                {current && !field.spec.options?.includes(current) && (
                  <option value={current}>{current}</option>
                )}
                {field.spec.options?.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : (
              <input
                {...props}
                type={
                  field.spec.type === "shortText" ? "text" : field.spec.type
                }
                maxLength={4000}
                step={field.spec.type === "number" ? "any" : undefined}
              />
            )}
          </label>
        );
      })}
    </fieldset>
  );
}
export default DynamicCustomFields;
