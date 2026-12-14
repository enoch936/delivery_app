import assert from "node:assert/strict";
import test from "node:test";
import { flattenCategoryTree, getCategoryProductCounts, getCategorySubtreeIds } from "./category-tree.js";

const categories = [
  {
    id: "food",
    parentId: null,
    children: [{ id: "traditional", parentId: "food", children: [{ id: "tibs", parentId: "traditional" }] }]
  },
  { id: "drinks", parentId: null }
];
const flatCategories = flattenCategoryTree(categories);

test("flattens nested categories once", () => {
  assert.deepEqual(flatCategories.map((category) => category.id), ["food", "traditional", "tibs", "drinks"]);
});

test("parent category selection includes every descendant", () => {
  assert.deepEqual([...getCategorySubtreeIds(flatCategories, "food")].sort(), ["food", "tibs", "traditional"]);
  assert.deepEqual([...getCategorySubtreeIds(flatCategories, "traditional")].sort(), ["tibs", "traditional"]);
  assert.deepEqual([...getCategorySubtreeIds(flatCategories, "missing")], []);
});

test("category product counts include products in descendants", () => {
  const counts = getCategoryProductCounts(flatCategories, [
    { categoryId: "tibs" },
    { categoryId: "traditional" },
    { categoryId: "drinks" },
    { categoryId: null }
  ]);
  assert.equal(counts.get("food"), 2);
  assert.equal(counts.get("traditional"), 2);
  assert.equal(counts.get("tibs"), 1);
  assert.equal(counts.get("drinks"), 1);
});