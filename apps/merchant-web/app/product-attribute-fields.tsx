type AttributeDefinition = Readonly<{
  key: string;
  label: string;
  fieldType: string;
  options: readonly string[];
  isRequired: boolean;
}>;

type ProductAttributeFieldsProps = Readonly<{
  definitions: readonly AttributeDefinition[];
  value: string;
  onChange: (value: string) => void;
}>;

function parseValues(rawValue: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(rawValue || "{}");
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

export function ProductAttributeFields({ definitions, value, onChange }: ProductAttributeFieldsProps) {
  if (definitions.length === 0) return null;

  const values = parseValues(value);
  const update = (key: string, nextValue: unknown) => {
    const next = { ...values };
    if (nextValue === undefined) delete next[key];
    else next[key] = nextValue;
    onChange(JSON.stringify(next));
  };

  return (
    <div className="product-attribute-fields">
      <p className="eyebrow">PRODUCT SPECIFICATIONS</p>
      {definitions.map((definition) => {
        const currentValue = values[definition.key];
        if (definition.fieldType === "boolean") {
          return (
            <label key={definition.key}>{definition.label}{definition.isRequired ? " *" : ""}
              <select
                value={typeof currentValue === "boolean" ? String(currentValue) : ""}
                onChange={(event) => update(definition.key, event.target.value === "" ? undefined : event.target.value === "true")}
              >
                <option value="">Choose {definition.label.toLowerCase()}</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </label>
          );
        }
        if (definition.fieldType === "multiselect") {
          const selected = Array.isArray(currentValue) ? currentValue.filter((option): option is string => typeof option === "string") : [];
          return (
            <fieldset className="attribute-multiselect" key={definition.key}>
              <legend>{definition.label}{definition.isRequired ? " *" : ""}</legend>
              {definition.options.map((option) => (
                <label className="check-row" key={option}>
                  <input
                    type="checkbox"
                    checked={selected.includes(option)}
                    onChange={(event) => update(definition.key, event.target.checked
                      ? [...selected, option]
                      : selected.filter((item) => item !== option))}
                  />
                  {option}
                </label>
              ))}
            </fieldset>
          );
        }
        if (definition.fieldType === "select") {
          return (
            <label key={definition.key}>{definition.label}{definition.isRequired ? " *" : ""}
              <select required={definition.isRequired} value={typeof currentValue === "string" ? currentValue : ""} onChange={(event) => update(definition.key, event.target.value || undefined)}>
                <option value="">Choose {definition.label.toLowerCase()}</option>
                {definition.options.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
          );
        }
        if (definition.fieldType === "number") {
          return (
            <label key={definition.key}>{definition.label}{definition.isRequired ? " *" : ""}
              <input
                type="number"
                step="any"
                required={definition.isRequired}
                value={typeof currentValue === "number" ? String(currentValue) : ""}
                onChange={(event) => update(definition.key, event.target.value === "" ? undefined : Number(event.target.value))}
              />
            </label>
          );
        }
        return (
          <label key={definition.key}>{definition.label}{definition.isRequired ? " *" : ""}
            <input
              value={typeof currentValue === "string" ? currentValue : ""}
              required={definition.isRequired}
              onChange={(event) => update(definition.key, event.target.value || undefined)}
            />
          </label>
        );
      })}
    </div>
  );
}