"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { currentUserId, downloadCsv } from "../lib/api";

export type TableColumn<T> = {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  sort?: (row: T) => string | number | null | undefined;
  defaultHidden?: boolean | undefined;
  align?: "left" | "right" | undefined;
};

export type TableFilter<T> = {
  key: string;
  label: string;
  options: readonly { value: string; label: string }[];
  match: (row: T, value: string) => boolean;
};

export type BulkAction<T> = {
  label: string;
  tone?: "danger" | undefined;
  onClick: (selected: T[]) => void;
};

type Props<T> = {
  tableId: string;
  rows: readonly T[];
  columns: readonly TableColumn<T>[];
  rowKey: (row: T) => string;
  rowTitle?: ((row: T) => string) | undefined;
  statusOf?: ((row: T) => string) | undefined;
  filters?: readonly TableFilter<T>[] | undefined;
  searchPlaceholder?: string | undefined;
  exportPath?: string | undefined;
  exportFilename?: string | undefined;
  pageSize?: number | undefined;
  renderDrawer?: ((row: T, close: () => void) => ReactNode) | undefined;
  bulkActions?: readonly BulkAction<T>[] | undefined;
  emptyMessage?: string | undefined;
  onError?: ((message: string) => void) | undefined;
};

type SavedView = {
  hidden: string[];
  search: string;
  filters: Record<string, string>;
  sortKey: string | null;
  sortDirection: "asc" | "desc";
  pageSize: number;
};

type Cursor = { id: string; sortValue: string; sortKey: string | null };

const PAGE_SIZES = [10, 25, 50, 100] as const;

function defaultView(hidden: readonly string[], pageSize: number): SavedView {
  return { hidden: [...hidden], search: "", filters: {}, sortKey: null, sortDirection: "asc", pageSize };
}

function viewKey(userId: string, tableId: string): string {
  return `delivery.admin.table.${userId}.${tableId}`;
}

function loadView(key: string, defaults: SavedView): SavedView {
  if (typeof window === "undefined") return defaults;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return defaults;
    const saved = JSON.parse(raw) as Partial<SavedView>;
    const filters = saved.filters && typeof saved.filters === "object"
      ? Object.fromEntries(Object.entries(saved.filters).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : {};
    return {
      hidden: Array.isArray(saved.hidden) ? saved.hidden.filter((item): item is string => typeof item === "string") : defaults.hidden,
      search: typeof saved.search === "string" ? saved.search : "",
      filters,
      sortKey: typeof saved.sortKey === "string" ? saved.sortKey : null,
      sortDirection: saved.sortDirection === "desc" ? "desc" : "asc",
      pageSize: typeof saved.pageSize === "number" && (PAGE_SIZES as readonly number[]).includes(saved.pageSize) ? saved.pageSize : defaults.pageSize
    };
  } catch {
    return defaults;
  }
}

function encodeCursor(cursor: Cursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeCursor(raw: string): Cursor | null {
  try {
    const binary = atob(raw);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<Cursor>;
    if (typeof parsed.id !== "string") return null;
    return {
      id: parsed.id,
      sortValue: typeof parsed.sortValue === "string" ? parsed.sortValue : "",
      sortKey: typeof parsed.sortKey === "string" ? parsed.sortKey : null
    };
  } catch {
    return null;
  }
}

function textOf(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (typeof node === "object" && "props" in node) {
    return textOf((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return "";
}

function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function compareValues(a: string | number | null | undefined, b: string | number | null | undefined): number {
  const aEmpty = a == null || a === "";
  const bEmpty = b == null || b === "";
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const aNumber = Number(a);
  const bNumber = Number(b);
  if (Number.isFinite(aNumber) && Number.isFinite(bNumber) && String(a).trim() !== "" && String(b).trim() !== "") {
    return aNumber - bNumber;
  }
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function statusFilterFromRows<T>(rows: readonly T[], statusOf: (row: T) => string): TableFilter<T> | null {
  const values = [...new Set(rows.map(statusOf).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (values.length === 0) return null;
  return {
    key: "status",
    label: "Status",
    options: values.map((value) => ({ value, label: value.replaceAll("_", " ").toUpperCase() })),
    match: (row, value) => statusOf(row) === value
  };
}

export function DataTable<T>({
  tableId,
  rows,
  columns,
  rowKey,
  rowTitle,
  statusOf,
  filters,
  searchPlaceholder,
  exportPath,
  exportFilename,
  pageSize = 25,
  renderDrawer,
  bulkActions,
  emptyMessage,
  onError
}: Props<T>) {
  const [view, setView] = useState<SavedView>(() => defaultView([], pageSize));
  const [userId, setUserId] = useState("anonymous");
  const [ready, setReady] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [history, setHistory] = useState<(string | null)[]>([null]);
  const [historyPosition, setHistoryPosition] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [drawerKey, setDrawerKey] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const defaultHiddenKeys = columns.filter((column) => column.defaultHidden).map((column) => column.key).join(",");
  const filterKeys = (filters ?? []).map((filter) => filter.key).join(",");

  useEffect(() => {
    const id = currentUserId();
    setUserId(id);
    setView(loadView(
      viewKey(id, tableId),
      defaultView(defaultHiddenKeys ? defaultHiddenKeys.split(",") : [], pageSize)
    ));
    setReady(true);
  }, [tableId, defaultHiddenKeys, pageSize]);

  useEffect(() => {
    if (!ready) return;
    try {
      window.localStorage.setItem(viewKey(userId, tableId), JSON.stringify(view));
    } catch {
      // Saved views are a convenience; storage failures must not block operations.
    }
  }, [ready, userId, tableId, view]);

  useEffect(() => {
    setHistory([null]);
    setHistoryPosition(0);
  }, [tableId, view.search, view.sortKey, view.sortDirection, view.pageSize, filterKeys, JSON.stringify(view.filters)]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (drawerKey != null) setDrawerKey(null);
      else if (columnsOpen) setColumnsOpen(false);
    }
    function onPointerDown(event: PointerEvent) {
      if (columnsOpen && menuRef.current && !menuRef.current.contains(event.target as Node)) setColumnsOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [drawerKey, columnsOpen]);

  const effectiveFilters = useMemo<TableFilter<T>[]>(() => {
    if (filters) return [...filters];
    if (statusOf) {
      const derived = statusFilterFromRows(rows, statusOf);
      return derived ? [derived] : [];
    }
    return [];
  }, [filters, rows, statusOf]);

  const visibleColumns = useMemo(
    () => columns.filter((column) => !view.hidden.includes(column.key)),
    [columns, view.hidden]
  );
  const sortColumn = useMemo(
    () => columns.find((column) => column.key === view.sortKey) ?? null,
    [columns, view.sortKey]
  );

  const sortValueOf = useCallback((row: T): string => {
    if (!sortColumn) return "";
    const value = sortColumn.sort ? sortColumn.sort(row) : textOf(sortColumn.render(row));
    return value == null ? "" : String(value);
  }, [sortColumn]);

  const processed = useMemo(() => {
    const term = view.search.trim().toLowerCase();
    const filtered = rows.filter((row) => {
      if (term) {
        const haystack = columns.map((column) => textOf(column.render(row))).join(" ").toLowerCase();
        if (!haystack.includes(term)) return false;
      }
      for (const filter of effectiveFilters) {
        const value = view.filters[filter.key];
        if (value && !filter.match(row, value)) return false;
      }
      return true;
    });
    if (!sortColumn) return filtered;
    const direction = view.sortDirection === "desc" ? -1 : 1;
    return [...filtered].sort((left, right) => {
      const compare = compareValues(
        sortColumn.sort ? sortColumn.sort(left) : textOf(sortColumn.render(left)),
        sortColumn.sort ? sortColumn.sort(right) : textOf(sortColumn.render(right))
      );
      return compare !== 0 ? compare * direction : rowKey(left).localeCompare(rowKey(right));
    });
  }, [rows, columns, effectiveFilters, view.search, view.filters, view.sortDirection, sortColumn, rowKey]);

  const cursorIndex = useMemo(() => {
    const raw = history[historyPosition];
    if (!raw) return -1;
    const cursor = decodeCursor(raw);
    if (!cursor || cursor.sortKey !== (sortColumn?.key ?? null)) return -1;
    const index = processed.findIndex((row) => rowKey(row) === cursor.id);
    if (index < 0) return -1;
    return sortValueOf(processed[index]!) === cursor.sortValue ? index : -1;
  }, [history, historyPosition, processed, rowKey, sortColumn, sortValueOf]);

  const start = cursorIndex + 1;
  const pageRows = processed.slice(start, start + view.pageSize);
  const hasNext = start + pageRows.length < processed.length;
  const hasPrev = historyPosition > 0;

  const drawerRow = useMemo(
    () => rows.find((row) => rowKey(row) === drawerKey) ?? null,
    [rows, rowKey, drawerKey]
  );

  function toggleSort(key: string) {
    setView((current) => {
      if (current.sortKey !== key) return { ...current, sortKey: key, sortDirection: "asc" };
      if (current.sortDirection === "asc") return { ...current, sortDirection: "desc" };
      return { ...current, sortKey: null, sortDirection: "asc" };
    });
  }

  function toggleColumn(key: string) {
    setView((current) => {
      const hidden = current.hidden.includes(key)
        ? current.hidden.filter((item) => item !== key)
        : visibleColumns.length > 1 ? [...current.hidden, key] : current.hidden;
      return { ...current, hidden };
    });
  }

  function goNext() {
    const last = pageRows.at(-1);
    if (!last || !hasNext) return;
    const cursor = encodeCursor({ id: rowKey(last), sortValue: sortValueOf(last), sortKey: sortColumn?.key ?? null });
    const nextHistory = [...history.slice(0, historyPosition + 1), cursor];
    setHistory(nextHistory);
    setHistoryPosition(nextHistory.length - 1);
  }

  function resetView() {
    try { window.localStorage.removeItem(viewKey(currentUserId(), tableId)); } catch { /* ignore */ }
    setView(defaultView(defaultHiddenKeys ? defaultHiddenKeys.split(",") : [], pageSize));
    setSelected(new Set());
  }

  function toggleSelected(key: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function togglePageSelection() {
    const keys = pageRows.map(rowKey);
    setSelected((current) => {
      const next = new Set(current);
      const allSelected = keys.every((key) => next.has(key));
      for (const key of keys) {
        if (allSelected) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  }

  async function exportCsv() {
    try {
      if (exportPath) {
        await downloadCsv(exportPath, exportFilename ?? `${tableId}.csv`);
        return;
      }
      const header = visibleColumns.map((column) => csvCell(column.label)).join(",");
      const lines = processed.map((row) => visibleColumns.map((column) => csvCell(textOf(column.render(row)))).join(","));
      const blob = new Blob([`\uFEFF${[header, ...lines].join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = exportFilename ?? `${tableId}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      onError?.(cause instanceof Error ? cause.message : "Could not export CSV.");
    }
  }

  const selectedRows = useMemo(
    () => rows.filter((row) => selected.has(rowKey(row))),
    [rows, selected, rowKey]
  );
  const allPageSelected = pageRows.length > 0 && pageRows.every((row) => selected.has(rowKey(row)));
  const hasCustomView = Boolean(view.search || view.sortKey || view.hidden.length || Object.values(view.filters).some(Boolean));

  return <div className="ops-table" data-table-id={tableId}>
    <div className="ops-table-controls">
      <input
        className="ops-table-search"
        value={view.search}
        onChange={(event) => setView((current) => ({ ...current, search: event.target.value }))}
        placeholder={searchPlaceholder ?? "Search this list…"}
        aria-label={`Search ${tableId}`}
      />
      {effectiveFilters.map((filter) => <label key={filter.key} className="ops-table-filter">
        {filter.label}
        <select
          value={view.filters[filter.key] ?? ""}
          onChange={(event) => setView((current) => {
            const next = { ...current.filters };
            if (event.target.value) next[filter.key] = event.target.value;
            else delete next[filter.key];
            return { ...current, filters: next };
          })}
        >
          <option value="">All {filter.label.toLowerCase()}</option>
          {filter.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>)}
      <label className="ops-table-filter">Rows
        <select value={view.pageSize} onChange={(event) => setView((current) => ({ ...current, pageSize: Number(event.target.value) }))}>
          {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
      <div className="ops-column-picker" ref={menuRef}>
        <button type="button" className="ghost" aria-expanded={columnsOpen} onClick={() => setColumnsOpen((open) => !open)}>
          Columns ({visibleColumns.length}/{columns.length})
        </button>
        {columnsOpen ? <div className="ops-column-menu" role="group" aria-label="Visible columns">
          {columns.map((column) => <label key={column.key} className="check">
            <input
              type="checkbox"
              checked={!view.hidden.includes(column.key)}
              disabled={!view.hidden.includes(column.key) && visibleColumns.length <= 1}
              onChange={() => toggleColumn(column.key)}
            />
            {column.label}
          </label>)}
        </div> : null}
      </div>
      <button type="button" className="ghost" onClick={() => void exportCsv()}>Export CSV</button>
      {hasCustomView ? <button type="button" className="link-button" onClick={resetView}>Reset view</button> : null}
    </div>

    {bulkActions && bulkActions.length > 0 && selectedRows.length > 0 ? <div className="ops-bulk-bar" role="status">
      <strong>{selectedRows.length} selected</strong>
      <div className="actions">
        {bulkActions.map((action) => <button
          key={action.label}
          type="button"
          className={action.tone === "danger" ? "ghost danger" : "ghost"}
          onClick={() => action.onClick(selectedRows)}
        >{action.label}</button>)}
        <button type="button" className="link-button" onClick={() => setSelected(new Set())}>Clear</button>
      </div>
    </div> : null}

    <div className="table-wrap ops-table-scroll">
      <table>
        <thead><tr>
          {bulkActions && bulkActions.length > 0 ? <th className="ops-check-col">
            <input type="checkbox" checked={allPageSelected} onChange={togglePageSelection} aria-label="Select all rows on this page" />
          </th> : null}
          {visibleColumns.map((column) => <th
            key={column.key}
            className={column.align === "right" ? "ops-right" : undefined}
            aria-sort={sortColumn?.key === column.key ? (view.sortDirection === "asc" ? "ascending" : "descending") : "none"}
          >
            <button type="button" className="ops-sort" onClick={() => toggleSort(column.key)}>
              {column.label}
              <span aria-hidden="true">{sortColumn?.key === column.key ? (view.sortDirection === "asc" ? " ▲" : " ▼") : " ↕"}</span>
            </button>
          </th>)}
        </tr></thead>
        <tbody>{pageRows.map((row) => {
          const key = rowKey(row);
          return <tr key={key} className="clickable-row" onClick={() => setDrawerKey(key)}>
            {bulkActions && bulkActions.length > 0 ? <td className="ops-check-col" onClick={(event) => event.stopPropagation()}>
              <input type="checkbox" checked={selected.has(key)} onChange={() => toggleSelected(key)} aria-label={`Select ${rowTitle ? rowTitle(row) : key}`} />
            </td> : null}
            {visibleColumns.map((column) => <td key={column.key} className={column.align === "right" ? "ops-right" : undefined}>
              {column.render(row)}
            </td>)}
          </tr>;
        })}</tbody>
      </table>
      {pageRows.length === 0 && <p className="empty">{emptyMessage ?? "No rows match the current view."}</p>}
    </div>

    <div className="ops-table-footer">
      <span>{processed.length === 0 ? "0 rows" : `${start + 1}–${start + pageRows.length} of ${processed.length} rows`}</span>
      <span className="muted ops-cursor-label" title={history[historyPosition] ?? "first page"}>
        cursor {history[historyPosition] ? history[historyPosition]!.slice(0, 10) : "start"}
      </span>
      <div className="actions">
        <button type="button" className="ghost" disabled={!hasPrev} onClick={() => setHistoryPosition((position) => Math.max(0, position - 1))}>Previous</button>
        <button type="button" className="ghost" disabled={!hasNext} onClick={goNext}>Next</button>
      </div>
    </div>

    {drawerRow ? <div className="ops-drawer-backdrop" onClick={() => setDrawerKey(null)}>
      <aside
        className="ops-drawer panel"
        role="dialog"
        aria-modal="true"
        aria-label={drawerTitleFor(rowTitle, drawerRow, rowKey(drawerRow))}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="panel-head">
          <div><p className="eyebrow">ROW DETAILS</p><h2>{drawerTitleFor(rowTitle, drawerRow, rowKey(drawerRow))}</h2></div>
          <button type="button" className="ghost" onClick={() => setDrawerKey(null)}>Close</button>
        </div>
        {renderDrawer ? renderDrawer(drawerRow, () => setDrawerKey(null)) : <dl className="detail-list">
          {visibleColumns.map((column) => <div key={column.key}><dt>{column.label}</dt><dd>{column.render(drawerRow)}</dd></div>)}
        </dl>}
      </aside>
    </div> : null}
  </div>;
}

function drawerTitleFor<T>(rowTitle: ((row: T) => string) | undefined, row: T, fallback: string): string {
  return rowTitle ? rowTitle(row) : fallback;
}
