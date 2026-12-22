export type CategoryNode = Readonly<{
  id: string;
  parentId: string | null;
  children?: readonly CategoryNode[];
}>;

export function flattenCategoryTree<T extends CategoryNode>(categories: readonly T[]): T[] {
  const flattened: T[] = [];
  const visited = new Set<string>();
  const visit = (nodes: readonly T[]) => {
    for (const category of nodes) {
      if (visited.has(category.id)) continue;
      visited.add(category.id);
      flattened.push(category);
      if (category.children?.length) visit(category.children as readonly T[]);
    }
  };
  visit(categories);
  return flattened;
}

export function getCategorySubtreeIds(categories: readonly CategoryNode[], categoryId: string): Set<string> {
  if (!categories.some((category) => category.id === categoryId)) return new Set();

  const childrenByParent = new Map<string, string[]>();
  for (const category of categories) {
    if (!category.parentId) continue;
    const children = childrenByParent.get(category.parentId) ?? [];
    children.push(category.id);
    childrenByParent.set(category.parentId, children);
  }

  const descendants = new Set<string>();
  const pending = [categoryId];
  while (pending.length > 0) {
    const currentId = pending.pop();
    if (!currentId || descendants.has(currentId)) continue;
    descendants.add(currentId);
    pending.push(...(childrenByParent.get(currentId) ?? []));
  }
  return descendants;
}

export function getCategoryProductCounts(
  categories: readonly CategoryNode[],
  products: readonly Readonly<{ categoryId: string | null }>[],
): Map<string, number> {
  const parentById = new Map(categories.map((category) => [category.id, category.parentId]));
  const counts = new Map<string, number>();
  for (const product of products) {
    const visited = new Set<string>();
    let categoryId = product.categoryId;
    while (categoryId && parentById.has(categoryId) && !visited.has(categoryId)) {
      visited.add(categoryId);
      counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1);
      categoryId = parentById.get(categoryId) ?? null;
    }
  }
  return counts;
}

export function orderCategoriesByTree<T extends CategoryNode>(categories: readonly T[]): Array<{ category: T; depth: number }> {
  const childrenByParent = new Map<string | null, T[]>();
  const ids = new Set(categories.map((category) => category.id));
  for (const category of categories) {
    const parentId = category.parentId && ids.has(category.parentId) ? category.parentId : null;
    const siblings = childrenByParent.get(parentId) ?? [];
    siblings.push(category);
    childrenByParent.set(parentId, siblings);
  }
  for (const siblings of childrenByParent.values()) {
    siblings.sort((a, b) => ((a as T & { sortOrder?: number }).sortOrder ?? 0) - ((b as T & { sortOrder?: number }).sortOrder ?? 0) || a.id.localeCompare(b.id));
  }
  const ordered: Array<{ category: T; depth: number }> = [];
  const visited = new Set<string>();
  const visit = (parentId: string | null, depth: number) => {
    for (const category of childrenByParent.get(parentId) ?? []) {
      if (visited.has(category.id)) continue;
      visited.add(category.id);
      ordered.push({ category, depth });
      visit(category.id, depth + 1);
    }
  };
  visit(null, 0);
  for (const category of categories) {
    if (visited.has(category.id)) continue;
    visited.add(category.id);
    ordered.push({ category, depth: 0 });
    visit(category.id, 1);
  }
  return ordered;
}
