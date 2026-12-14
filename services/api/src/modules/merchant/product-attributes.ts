export type ProductAttributeDefinition = Readonly<{
  key: string;
  label: string;
  fieldType: string;
  options: readonly string[];
  isRequired: boolean;
}>;

export function validateProductAttributes(
  definitions: readonly ProductAttributeDefinition[],
  values: Readonly<Record<string, unknown>>,
): string[] {
  const errors: string[] = [];
  for (const definition of definitions) {
    const value = values[definition.key];
    const empty = value === undefined || value === null || (typeof value === "string" && value.trim() === "") || (Array.isArray(value) && value.length === 0);
    if (empty) {
      if (definition.isRequired) errors.push(`${definition.label} is required.`);
      continue;
    }

    const valid = definition.fieldType === "text"
      ? typeof value === "string"
      : definition.fieldType === "number"
        ? typeof value === "number" && Number.isFinite(value)
        : definition.fieldType === "boolean"
          ? typeof value === "boolean"
          : definition.fieldType === "select"
            ? typeof value === "string" && definition.options.includes(value)
            : definition.fieldType === "multiselect"
              ? Array.isArray(value) && value.every((option) => typeof option === "string" && definition.options.includes(option))
              : false;

    if (!valid) errors.push(`${definition.label} has an invalid value.`);
  }
  return errors;
}