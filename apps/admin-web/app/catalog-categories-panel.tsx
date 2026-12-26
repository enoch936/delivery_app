"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../lib/api";
import type { CatalogCategoryRow } from "./admin-types";

type Draft = {
  id?: string;
  parentId: string;
  slug: string;
  displayName: string;
  description: string;
  icon: string;
  imageUrl: string;
  businessKinds: string;
  sortOrder: number;
  isActive: boolean;
};

const EMPTY: Draft = { parentId: "", slug: "", displayName: "", description: "", icon: "", imageUrl: "", businessKinds: "", sortOrder: 0, isActive: true };

function toDraft(row: CatalogCategoryRow): Draft {
  return {
    id: row.id,
    parentId: row.parentId ?? "",
    slug: row.slug,
    displayName: row.displayName,
    description: row.description ?? "",
    icon: row.icon ?? "",
    imageUrl: row.imageUrl ?? "",
    businessKinds: row.businessKinds.join(", "),
    sortOrder: row.sortOrder,
    isActive: row.isActive
  };
}

function parseKinds(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function walk(rows: CatalogCategoryRow[], parentId: string | null, depth: number, out: Array<CatalogCategoryRow & { depth: number }>) {
  for (const row of rows.filter((item) => item.parentId === parentId).sort((a, b) => a.sortOrder - b.sortOrder || a.displayName.localeCompare(b.displayName))) {
    out.push({ ...row, depth });
    walk(rows, row.id, depth + 1, out);
  }
}

function descendantIds(rows: CatalogCategoryRow[], id: string): Set<string> {
  const out = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const current = stack.pop()!;
    for (const row of rows) {
      if (row.parentId === current && !out.has(row.id)) { out.add(row.id); stack.push(row.id); }
    }
  }
  return out;
}

export function CatalogCategoriesPanel({ notify, onError }: { notify: (message: string) => void; onError: (message: string) => void }) {
  const [rows, setRows] = useState<CatalogCategoryRow[]>([]);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    onError("");
    try {
      const qs = new URLSearchParams({ limit: "200" });
      if (status) qs.set("status", status);
      const result = await api<{ items: CatalogCategoryRow[] }>(`/v1/admin/catalog-categories?${qs.toString()}`);
      setRows(result.items);
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not load categories."); }
  }, [onError, status]);

  useEffect(() => { void load(); }, [load]);

  const ordered = useMemo(() => {
    const flat: Array<CatalogCategoryRow & { depth: number }> = [];
    walk(rows, null, 0, flat);
    const orphans = rows.filter((row) => row.parentId && !rows.some((parent) => parent.id === row.parentId)).map((row) => ({ ...row, depth: 0 }));
    const merged = [...flat, ...orphans.filter((orphan) => !flat.some((row) => row.id === orphan.id))];
    const q = query.trim().toLowerCase();
    return q ? merged.filter((row) => [row.displayName, row.slug, row.description ?? "", row.businessKinds.join(" ")].join(" ").toLowerCase().includes(q)) : merged;
  }, [rows, query]);

  const blockedParentIds = useMemo(() => draft.id ? new Set([draft.id, ...descendantIds(rows, draft.id)]) : new Set<string>(), [draft.id, rows]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (draft.parentId && blockedParentIds.has(draft.parentId)) { onError("A category cannot be its own parent or child."); return; }
    setBusy(true);
    onError("");
    const payload = {
      displayName: draft.displayName.trim(),
      description: draft.description.trim() || null,
      icon: draft.icon.trim() || null,
      imageUrl: draft.imageUrl.trim() || null,
      businessKinds: parseKinds(draft.businessKinds),
      sortOrder: Number(draft.sortOrder) || 0,
      isActive: draft.isActive,
      parentId: draft.parentId || null
    };
    try {
      if (draft.id) {
        await api(`/v1/admin/catalog-categories/${draft.id}`, { method: "PATCH", body: JSON.stringify(payload) });
        notify("Category updated.");
      } else {
        await api("/v1/admin/catalog-categories", { method: "POST", body: JSON.stringify({ ...payload, slug: draft.slug.trim() }) });
        notify("Category created.");
      }
      setDraft(EMPTY);
      await load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not save category."); }
    finally { setBusy(false); }
  }

  async function quickToggle(row: CatalogCategoryRow) {
    try {
      await api(`/v1/admin/catalog-categories/${row.id}`, { method: "PATCH", body: JSON.stringify({ isActive: !row.isActive }) });
      notify(`${row.displayName} ${row.isActive ? "disabled" : "enabled"}.`);
      await load();
    } catch (cause) { onError(cause instanceof Error ? cause.message : "Could not update category."); }
  }

  return <section className="stack">
    <div className="two-column">
      <div className="panel stack">
        <div className="panel-head"><div><p className="eyebrow">CATALOG CATEGORIES</p><h2>Category taxonomy</h2><p className="muted">Nested categories used by discovery and merchant catalogs. Changes are audited.</p></div></div>
        <div className="filters">
          <input placeholder="Search name, slug, business kind" value={query} onChange={(event) => setQuery(event.target.value)} />
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option>
          </select>
          <button className="ghost" type="button" onClick={() => void load()}>Refresh</button>
        </div>
        <div className="table-wrap"><table><thead><tr><th>Name</th><th>Slug</th><th>Parent</th><th>Kinds</th><th>Sort</th><th>Status</th><th></th></tr></thead>
          <tbody>{ordered.map((row) => <tr key={row.id}>
            <td style={{ paddingLeft: 12 + row.depth * 18 }}><strong>{row.depth > 0 ? "↳ " : ""}{row.displayName}</strong>{row.description ? <small className="block muted">{row.description}</small> : null}</td>
            <td><code>{row.slug}</code></td>
            <td>{rows.find((item) => item.id === row.parentId)?.displayName ?? "—"}</td>
            <td>{row.businessKinds.length ? row.businessKinds.join(", ") : "all"}</td>
            <td>{row.sortOrder}</td>
            <td><span className={row.isActive ? "pill pill-ok" : "pill pill-muted"}>{row.isActive ? "Active" : "Inactive"}</span></td>
            <td className="actions-inline">
              <button className="ghost" type="button" onClick={() => setDraft(toDraft(row))}>Edit</button>
              <button className="ghost" type="button" onClick={() => setDraft({ ...EMPTY, parentId: row.id })}>Add child</button>
              <button className="ghost" type="button" onClick={() => void quickToggle(row)}>{row.isActive ? "Disable" : "Enable"}</button>
            </td>
          </tr>)}</tbody>
        </table>{ordered.length === 0 && <p className="empty">No categories found.</p>}</div>
      </div>
      <form className="panel stack" onSubmit={(event) => void save(event)}>
        <div className="panel-head"><div><p className="eyebrow">{draft.id ? "EDIT CATEGORY" : "NEW CATEGORY"}</p><h2>{draft.id ? "Update category" : "Create category"}</h2></div>{draft.id ? <button className="ghost" type="button" onClick={() => setDraft(EMPTY)}>New</button> : null}</div>
        <div className="form-grid">
          <label>Name<input required value={draft.displayName} onChange={(event) => setDraft({ ...draft, displayName: event.target.value })} /></label>
          <label>Slug<input required disabled={Boolean(draft.id)} value={draft.slug} onChange={(event) => setDraft({ ...draft, slug: event.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, "-") })} /></label>
          <label>Parent<select value={draft.parentId} onChange={(event) => setDraft({ ...draft, parentId: event.target.value })}>
            <option value="">No parent (top level)</option>
            {rows.filter((row) => !blockedParentIds.has(row.id)).sort((a, b) => a.displayName.localeCompare(b.displayName)).map((row) => <option key={row.id} value={row.id}>{row.displayName}</option>)}
          </select></label>
          <label>Sort order<input type="number" value={draft.sortOrder} onChange={(event) => setDraft({ ...draft, sortOrder: Number(event.target.value) })} /></label>
          <label>Business kinds<input placeholder="retail, restaurant, pharmacy" value={draft.businessKinds} onChange={(event) => setDraft({ ...draft, businessKinds: event.target.value })} /></label>
          <label>Icon<input value={draft.icon} onChange={(event) => setDraft({ ...draft, icon: event.target.value })} /></label>
          <label>Image URL<input value={draft.imageUrl} onChange={(event) => setDraft({ ...draft, imageUrl: event.target.value })} /></label>
          <label className="checkbox-row"><input type="checkbox" checked={draft.isActive} onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} /> Active</label>
        </div>
        <label>Description<textarea rows={3} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></label>
        <div className="actions-inline"><button disabled={busy} type="submit">{busy ? "Saving..." : draft.id ? "Save changes" : "Create category"}</button></div>
      </form>
    </div>
  </section>;
}
