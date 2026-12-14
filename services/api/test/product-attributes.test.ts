import assert from "node:assert/strict";
import test from "node:test";
import { validateProductAttributes, type ProductAttributeDefinition } from "../src/modules/merchant/product-attributes.js";

const definitions: ProductAttributeDefinition[] = [
  { key: "model", label: "Model", fieldType: "text", options: [], isRequired: true },
  { key: "storage", label: "Storage", fieldType: "select", options: ["128 GB", "256 GB"], isRequired: true },
  { key: "weight", label: "Weight", fieldType: "number", options: [], isRequired: false },
  { key: "refurbished", label: "Refurbished", fieldType: "boolean", options: [], isRequired: false },
  { key: "colors", label: "Colors", fieldType: "multiselect", options: ["Black", "Silver"], isRequired: false }
];

test("accepts values that match the category attribute schema", () => {
  assert.deepEqual(validateProductAttributes(definitions, {
    model: "A1",
    storage: "128 GB",
    weight: 180,
    refurbished: false,
    colors: ["Black", "Silver"]
  }), []);
});

test("rejects missing required and incorrectly typed category attributes", () => {
  assert.deepEqual(validateProductAttributes(definitions, {
    model: " ",
    storage: "1 TB",
    weight: "180",
    refurbished: "false",
    colors: ["Blue"]
  }), [
    "Model is required.",
    "Storage has an invalid value.",
    "Weight has an invalid value.",
    "Refurbished has an invalid value.",
    "Colors has an invalid value."
  ]);
});