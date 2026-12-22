"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { api, apiBaseUrl, apiBlob, money } from "../lib/api";
import { getCategoryProductCounts, getCategorySubtreeIds, orderCategoriesByTree } from "../lib/category-tree";
import { BULK_IMPORT_PLACEHOLDER } from "./merchant-types";
import type {
  MenuCategory,
  MenuProduct,
  MenuProductImage,
  MenuResponse,
  MerchantMe,
  MerchantOptionGroup,
  MerchantOptionTemplate,
} from "./merchant-types";
type MenuQrRow = {
  id: string;
  code: string;
  label: string | null;
  locationId: string | null;
  isActive: boolean;
  fulfillmentMode: "pickup" | "table";
  tableLabel: string | null;
  createdAt: string;
};
async function prepareProductImageUpload(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }
  if (file.size > 8 * 1024 * 1024) throw new Error("Choose a photo smaller than 8 MB.");
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width < 64 || bitmap.height < 64) throw new Error("Choose an image at least 64×64 pixels.");
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot process images.");
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) throw new Error("Could not prepare that photo.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return { fileName: "product-photo.jpg", contentType: "image/jpeg", dataBase64: btoa(binary) };
  } finally {
    bitmap.close();
  }
}
function downloadMenuQr(id: string, code: string) {
  const svg = document.getElementById(`menu-qr-${id}`);
  if (!(svg instanceof SVGSVGElement)) return;
  const source = new XMLSerializer().serializeToString(svg);
  const url = URL.createObjectURL(new Blob([source], { type: "image/svg+xml;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `digital-menu-${code}.svg`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function menuQrPublicUrl(code: string) {
  if (typeof window === "undefined") return `/menu/qr/${code}`;
  return `${window.location.origin}/menu/qr/${code}`;
}
export function Menu({ me, reload, notify }: { me: MerchantMe; reload: () => Promise<void>; notify: (message: string) => void }) {
  const [menu, setMenu] = useState<MenuResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [compareAtPrice, setCompareAtPrice] = useState("");
  const [stock, setStock] = useState("0");
  const [categoryId, setCategoryId] = useState("");
  const [creating, setCreating] = useState(false);
  const [categoryName, setCategoryName] = useState("");
  const [categoryParentId, setCategoryParentId] = useState("");
  const [categoryDescription, setCategoryDescription] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState("all");
  const [productSearch, setProductSearch] = useState("");
  const [brand, setBrand] = useState("");
  const [description, setDescription] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [sku, setSku] = useState("");
  const [prepMinutes, setPrepMinutes] = useState("15");
  const [attributesJson, setAttributesJson] = useState("{}");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [edit, setEdit] = useState<{
    displayName: string;
    description: string;
    imageUrl: string;
    basePriceMinor: string;
    compareAtPriceMinor: string;
    categoryId: string;
    isAvailable: boolean;
    prepMinutes: string;
    brand: string;
    attributesJson: string;
  } | null>(null);
  const [newImageUrl, setNewImageUrl] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [categoryDraft, setCategoryDraft] = useState<{
    displayName: string;
    sortOrder: string;
    parentId: string;
    description: string;
  } | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);
  const [draggedCategoryId, setDraggedCategoryId] = useState<string | null>(null);
  const [archiveCategoryId, setArchiveCategoryId] = useState<string | null>(null);
  const [archiveMoveTarget, setArchiveMoveTarget] = useState("");
  const [attrDraft, setAttrDraft] = useState({ key: "", label: "", fieldType: "text", options: "", isRequired: false });
  const [optionGroups, setOptionGroups] = useState<MerchantOptionGroup[]>([]);
  const [optionGroupName, setOptionGroupName] = useState("");
  const [optionGroupDescription, setOptionGroupDescription] = useState("");
  const [newGroupSelectionType, setNewGroupSelectionType] = useState<"single" | "multi">("single");
  const [newGroupRequired, setNewGroupRequired] = useState(false);
  const [newGroupMin, setNewGroupMin] = useState("0");
  const [newGroupMax, setNewGroupMax] = useState("5");
  const [optionTemplateName, setOptionTemplateName] = useState("");
  const [optionTemplateDescription, setOptionTemplateDescription] = useState("");
  const [optionTemplates, setOptionTemplates] = useState<MerchantOptionTemplate[]>([]);
  const [selectedOptionTemplateId, setSelectedOptionTemplateId] = useState("");
  const [optionName, setOptionName] = useState("");
  const [optionDescription, setOptionDescription] = useState("");
  const [optionPriceDelta, setOptionPriceDelta] = useState("0");
  const [optionPaidExtra, setOptionPaidExtra] = useState(false);
  const [optionDefault, setOptionDefault] = useState(false);
  const [busyOption, setBusyOption] = useState(false);
  const [qrCodes, setQrCodes] = useState<MenuQrRow[]>([]);
  const [qrLabel, setQrLabel] = useState("");
  const [qrLocationId, setQrLocationId] = useState(() => me.locations.find((location) => location.isActive)?.id ?? "");
  const [qrMode, setQrMode] = useState<"pickup" | "table">("pickup");
  const [qrTableLabel, setQrTableLabel] = useState("");
  const [qrBusy, setQrBusy] = useState(false);
  useEffect(() => {
    if (me.locations.some((location) => location.id === qrLocationId && location.isActive)) return;
    setQrLocationId(me.locations.find((location) => location.isActive)?.id ?? "");
  }, [me.locations, qrLocationId]);
  const load = useCallback(async (): Promise<MenuResponse | null> => {
    setLoading(true);
    setError(null);
    try {
      const [m, qr] = await Promise.all([
        api<MenuResponse>("/v1/merchant/menu"),
        api<{ items: MenuQrRow[] }>("/v1/merchant/menu-qr").catch(() => ({ items: [] as MenuQrRow[] })),
      ]);
      setMenu(m);
      setQrCodes(qr.items ?? []);
      return m;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the menu.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function createProduct(event: React.FormEvent) {
    event.preventDefault();
    const priceMinor = Math.round(Number(price) * 100);
    if (!Number.isFinite(priceMinor) || priceMinor < 0) return notify("Enter a valid ETB price.");
    const compareAt = compareAtPrice.trim() ? Math.round(Number(compareAtPrice) * 100) : undefined;
    let attributes: Record<string, unknown> | undefined;
    if (attributesJson.trim()) {
      try {
        attributes = JSON.parse(attributesJson) as Record<string, unknown>;
      } catch {
        return notify("Attributes must be valid JSON.");
      }
    }
    setCreating(true);
    try {
      await api("/v1/merchant/products", {
        method: "POST",
        body: JSON.stringify({
          displayName: name.trim(),
          basePriceMinor: priceMinor,
          compareAtPriceMinor: Number.isFinite(compareAt) ? compareAt : undefined,
          currency: "ETB",
          initialStock: Number(stock) || 0,
          categoryId: categoryId || undefined,
          brand: brand.trim() || undefined,
          description: description.trim() || undefined,
          imageUrl: imageUrl.trim() || undefined,
          sku: sku.trim() || undefined,
          prepMinutes: Number(prepMinutes) || 0,
          attributes,
        }),
      });
      notify(`${name} added to the menu.`);
      setName("");
      setPrice("");
      setStock("0");
      setCompareAtPrice("");
      setBrand("");
      setDescription("");
      setImageUrl("");
      setSku("");
      setPrepMinutes("15");
      setAttributesJson("{}");
      await Promise.all([load(), reload()]);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not create the product.");
    } finally {
      setCreating(false);
    }
  }
  async function createCategory(event: React.FormEvent) {
    event.preventDefault();
    const slug = categoryName
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    if (!slug) return notify("Enter a category name.");
    try {
      await api("/v1/merchant/categories", {
        method: "POST",
        body: JSON.stringify({
          slug,
          displayName: categoryName.trim(),
          parentId: categoryParentId || undefined,
          description: categoryDescription.trim() || undefined,
        }),
      });
      notify("Category created.");
      setCategoryName("");
      setCategoryParentId("");
      setCategoryDescription("");
      const [refreshedMenu] = await Promise.all([load(), reload()]);
      const createdCategory = refreshedMenu?.categories.find((category) => category.slug === slug);
      if (createdCategory) setSelectedCategoryId(createdCategory.id);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not create the category.");
    }
  }
  async function startEditCategory(category: {
    id: string;
    displayName: string;
    sortOrder: number;
    parentId?: string | null;
    description?: string | null;
  }) {
    setEditingCategoryId(category.id);
    setCategoryDraft({
      displayName: category.displayName,
      sortOrder: String(category.sortOrder),
      parentId: category.parentId ?? "",
      description: category.description ?? "",
    });
  }
  async function addCategoryAttribute(categoryId: string) {
    if (!attrDraft.label.trim()) return notify("Enter an attribute label.");
    const key =
      attrDraft.key.trim() ||
      attrDraft.label
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "");
    const options = attrDraft.options
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
    try {
      await api(`/v1/merchant/categories/${categoryId}/attributes`, {
        method: "POST",
        body: JSON.stringify({
          key,
          label: attrDraft.label.trim(),
          fieldType: attrDraft.fieldType,
          isRequired: attrDraft.isRequired,
          options: options.length ? options : undefined,
        }),
      });
      setAttrDraft({ key: "", label: "", fieldType: "text", options: "", isRequired: false });
      notify("Attribute added.");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not add attribute.");
    }
  }
  async function removeCategoryAttribute(attributeId: string) {
    try {
      await api(`/v1/merchant/category-attributes/${attributeId}`, { method: "DELETE" });
      notify("Attribute removed.");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not remove attribute.");
    }
  }
  async function saveCategoryEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editingCategoryId || !categoryDraft) return;
    setSavingCategory(true);
    try {
      await api(`/v1/merchant/categories/${editingCategoryId}`, {
        method: "PATCH",
        body: JSON.stringify({
          displayName: categoryDraft.displayName,
          sortOrder: Number(categoryDraft.sortOrder) || 0,
          parentId: categoryDraft.parentId || null,
          description: categoryDraft.description || null,
        }),
      });
      notify("Category updated.");
      setEditingCategoryId(null);
      setCategoryDraft(null);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the category.");
    } finally {
      setSavingCategory(false);
    }
  }
  async function archiveCategory(category: { id: string; displayName: string }) {
    const children = (menu?.categories ?? []).filter((candidate) => candidate.parentId === category.id);
    const products = (menu?.products ?? []).filter((product) => product.categoryId === category.id);
    if (children.length || products.length) {
      setArchiveCategoryId(category.id);
      setArchiveMoveTarget("");
      return;
    }
    try {
      await api(`/v1/merchant/categories/${category.id}/archive`, { method: "POST" });
      notify(`${category.displayName} archived.`);
      if (selectedCategoryId === category.id) setSelectedCategoryId("all");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not archive the category.");
    }
  }
  async function moveContentsAndArchive() {
    const category = menu?.categories.find((candidate) => candidate.id === archiveCategoryId);
    if (!category || !archiveCategoryId) return;
    const targetId = archiveMoveTarget || null;
    const subtree = getCategorySubtreeIds(menu?.categories ?? [], archiveCategoryId);
    if (targetId && subtree.has(targetId)) return notify("Choose a destination outside this category's own tree.");
    try {
      const children = (menu?.categories ?? []).filter((candidate) => candidate.parentId === archiveCategoryId);
      const products = (menu?.products ?? []).filter((product) => product.categoryId === archiveCategoryId);
      await Promise.all([
        ...children.map((child) =>
          api(`/v1/merchant/categories/${child.id}`, { method: "PATCH", body: JSON.stringify({ parentId: targetId }) }),
        ),
        ...products.map((product) =>
          api(`/v1/merchant/products/${product.id}`, { method: "PATCH", body: JSON.stringify({ categoryId: targetId }) }),
        ),
      ]);
      await api(`/v1/merchant/categories/${archiveCategoryId}/archive`, { method: "POST" });
      setArchiveCategoryId(null);
      notify(`${category.displayName} archived after moving its contents.`);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not move and archive this category.");
    }
  }
  async function toggleCategoryActive(category: MenuCategory) {
    try {
      await api(`/v1/merchant/categories/${category.id}`, { method: "PATCH", body: JSON.stringify({ isActive: !category.isActive }) });
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the category visibility.");
    }
  }
  async function reorderCategories(sourceId: string, targetId: string) {
    if (sourceId === targetId) return;
    const categories = menu?.categories ?? [];
    const source = categories.find((category) => category.id === sourceId);
    const target = categories.find((category) => category.id === targetId);
    if (!source || !target || source.parentId !== target.parentId)
      return notify("Drag categories between siblings; use Edit to move one to a different parent.");
    const siblings = categories
      .filter((category) => category.parentId === source.parentId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.displayName.localeCompare(b.displayName));
    const from = siblings.findIndex((category) => category.id === sourceId);
    const to = siblings.findIndex((category) => category.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = siblings.splice(from, 1);
    siblings.splice(to, 0, moved!);
    try {
      await Promise.all(
        siblings.map((category, index) =>
          api(`/v1/merchant/categories/${category.id}`, { method: "PATCH", body: JSON.stringify({ sortOrder: index }) }),
        ),
      );
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not reorder categories.");
    }
  }
  async function setInventory(product: MenuProduct, quantity: number) {
    try {
      await api(`/v1/merchant/products/${product.id}/inventory`, { method: "PATCH", body: JSON.stringify({ quantity }) });
      notify(`${product.displayName} stock set to ${quantity}.`);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update stock.");
    }
  }
  async function toggleProduct(product: MenuProduct) {
    try {
      await api(`/v1/merchant/products/${product.id}`, { method: "PATCH", body: JSON.stringify({ isAvailable: !product.isAvailable }) });
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the product.");
    }
  }
  async function startEdit(product: MenuProduct) {
    setEditingId(product.id);
    setEdit({
      displayName: product.displayName,
      description: product.description ?? "",
      imageUrl: product.imageUrl ?? "",
      basePriceMinor: (product.basePriceMinor / 100).toFixed(2),
      compareAtPriceMinor: product.compareAtPriceMinor ? (product.compareAtPriceMinor / 100).toFixed(2) : "",
      categoryId: product.categoryId ?? "",
      isAvailable: product.isAvailable,
      prepMinutes: String(product.prepMinutes ?? 0),
      brand: product.brand ?? "",
      attributesJson: JSON.stringify(product.attributes ?? {}, null, 0),
    });
    setOptionGroups([]);
    try {
      const [result, templates] = await Promise.all([
        api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${product.id}/options`),
        api<{ items: MerchantOptionTemplate[] }>("/v1/merchant/option-templates"),
      ]);
      setOptionGroups(result.groups ?? []);
      setOptionTemplates(templates.items ?? []);
    } catch {
      setOptionGroups([]);
      setOptionTemplates([]);
    }
  }
  async function createOptionGroup(event: React.FormEvent) {
    event.preventDefault();
    if (!editingId) return;
    const displayName = optionGroupName.trim();
    if (!displayName) return notify("Enter an option group name.");
    try {
      const maxSelections = newGroupSelectionType === "single" ? 1 : Math.min(20, Math.max(1, Number(newGroupMax) || 1));
      const minSelections = newGroupRequired ? Math.max(1, Number(newGroupMin) || 1) : Math.max(0, Number(newGroupMin) || 0);
      if (minSelections > maxSelections) return notify("The minimum cannot be higher than the maximum.");
      const result = await api<{ id: string; displayName: string }>(`/v1/merchant/products/${editingId}/options`, {
        method: "POST",
        body: JSON.stringify({
          displayName,
          description: optionGroupDescription.trim() || undefined,
          selectionType: newGroupSelectionType,
          isRequired: newGroupRequired,
          minSelections,
          maxSelections,
        }),
      });
      notify(`Option group "${result.displayName}" created.`);
      setOptionGroupName("");
      setOptionGroupDescription("");
      setNewGroupSelectionType("single");
      setNewGroupRequired(false);
      setNewGroupMin("0");
      setNewGroupMax("5");
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not create the option group.");
    }
  }
  async function updateOptionGroup(groupId: string, values: Record<string, unknown>) {
    try {
      await api(`/v1/merchant/products/option-groups/${groupId}`, { method: "PATCH", body: JSON.stringify(values) });
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the option group.");
    }
  }
  async function saveOptionTemplate() {
    const displayName = optionTemplateName.trim();
    if (!displayName || !optionGroups.length) return notify("Name the template and add at least one option group first.");
    try {
      const result = await api<{ id: string; displayName: string }>("/v1/merchant/option-templates", {
        method: "POST",
        body: JSON.stringify({
          displayName,
          description: optionTemplateDescription.trim() || undefined,
          groups: optionGroups.map((group) => ({
            displayName: group.displayName,
            description: group.description || undefined,
            selectionType: group.selectionType,
            isRequired: group.isRequired,
            minSelections: group.minSelections,
            maxSelections: group.maxSelections,
            options: group.options.map((option) => ({
              displayName: option.displayName,
              description: option.description || undefined,
              priceDeltaMinor: option.priceDeltaMinor,
              isPaidExtra: option.isPaidExtra,
              isDefault: option.isDefault,
            })),
          })),
        }),
      });
      const refreshed = await api<{ items: MerchantOptionTemplate[] }>("/v1/merchant/option-templates");
      setOptionTemplates(refreshed.items ?? []);
      setOptionTemplateName("");
      setOptionTemplateDescription("");
      notify(`Saved option template "${result.displayName}".`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not save the option template.");
    }
  }
  async function updateOptionTemplate() {
    if (!selectedOptionTemplateId || !optionGroups.length) return;
    const template = optionTemplates.find((item) => item.id === selectedOptionTemplateId);
    if (!template) return;
    try {
      await api(`/v1/merchant/option-templates/${selectedOptionTemplateId}`, {
        method: "PATCH",
        body: JSON.stringify({
          displayName: template.displayName,
          description: template.description || undefined,
          groups: optionGroups.map((group) => ({
            displayName: group.displayName,
            description: group.description || undefined,
            selectionType: group.selectionType,
            isRequired: group.isRequired,
            minSelections: group.minSelections,
            maxSelections: group.maxSelections,
            options: group.options.map((option) => ({
              displayName: option.displayName,
              description: option.description || undefined,
              priceDeltaMinor: option.priceDeltaMinor,
              isPaidExtra: option.isPaidExtra,
              isDefault: option.isDefault,
            })),
          })),
        }),
      });
      const refreshed = await api<{ items: MerchantOptionTemplate[] }>("/v1/merchant/option-templates");
      setOptionTemplates(refreshed.items ?? []);
      notify("Template updated; attached products now share these changes.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the option template.");
    }
  }
  async function applyOptionTemplate() {
    if (!editingId || !selectedOptionTemplateId) return;
    try {
      const result = await api<{ templateName: string }>(
        `/v1/merchant/products/${editingId}/options/templates/${selectedOptionTemplateId}/apply`,
        { method: "POST" },
      );
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
      setSelectedOptionTemplateId("");
      notify(`Applied "${result.templateName}".`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not apply the option template.");
    }
  }
  async function createOption(groupId: string, event: React.FormEvent) {
    event.preventDefault();
    const displayName = optionName.trim();
    const priceDelta = Math.round(Number(optionPriceDelta) * 100);
    if (!displayName || !Number.isFinite(priceDelta) || priceDelta < 0) return notify("Enter a valid option name and price delta.");
    setBusyOption(true);
    try {
      await api(`/v1/merchant/products/${editingId}/options/${groupId}`, {
        method: "POST",
        body: JSON.stringify({
          displayName,
          description: optionDescription.trim() || undefined,
          priceDeltaMinor: optionPaidExtra ? priceDelta : 0,
          isPaidExtra: optionPaidExtra,
          isDefault: optionDefault,
        }),
      });
      notify(`${displayName} option added.`);
      setOptionName("");
      setOptionDescription("");
      setOptionPriceDelta("0");
      setOptionPaidExtra(false);
      setOptionDefault(false);
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not add the option.");
    } finally {
      setBusyOption(false);
    }
  }
  async function updateOption(optionId: string, values: Record<string, unknown>) {
    try {
      await api(`/v1/merchant/products/options/${optionId}`, { method: "PATCH", body: JSON.stringify(values) });
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the option.");
    }
  }
  async function toggleOption(optionId: string, available: boolean) {
    try {
      await api(`/v1/merchant/products/options/${optionId}`, { method: "PATCH", body: JSON.stringify({ isAvailable: available }) });
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the option.");
    }
  }
  async function deleteOption(optionId: string) {
    try {
      await api(`/v1/merchant/products/options/${optionId}`, { method: "DELETE" });
      const refreshed = await api<{ groups: MerchantOptionGroup[] }>(`/v1/merchant/products/${editingId}/options`);
      setOptionGroups(refreshed.groups ?? []);
      notify("Option deleted.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not delete the option.");
    }
  }
  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editingId || !edit) return;
    const priceMinor = Math.round(Number(edit.basePriceMinor) * 100);
    if (!Number.isFinite(priceMinor) || priceMinor < 0) return notify("Enter a valid ETB price.");
    const compareAt = edit.compareAtPriceMinor.trim() ? Math.round(Number(edit.compareAtPriceMinor) * 100) : null;
    let attributes: Record<string, unknown> = {};
    try {
      attributes = JSON.parse(edit.attributesJson || "{}") as Record<string, unknown>;
    } catch {
      return notify("Attributes must be valid JSON.");
    }
    setCreating(true);
    try {
      await api(`/v1/merchant/products/${editingId}`, {
        method: "PATCH",
        body: JSON.stringify({
          displayName: edit.displayName,
          description: edit.description,
          imageUrl: edit.imageUrl,
          basePriceMinor: priceMinor,
          compareAtPriceMinor: Number.isFinite(compareAt as number) ? compareAt : null,
          categoryId: edit.categoryId || null,
          isAvailable: edit.isAvailable,
          prepMinutes: Number(edit.prepMinutes) || 0,
          brand: edit.brand || undefined,
          attributes,
        }),
      });
      notify("Product updated.");
      setEditingId(null);
      setEdit(null);
      await Promise.all([load(), reload()]);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the product.");
    } finally {
      setCreating(false);
    }
  }
  async function addProductImage() {
    if (!editingId || !newImageUrl.trim()) return;
    try {
      await api(`/v1/merchant/products/${editingId}/images`, {
        method: "POST",
        body: JSON.stringify({ imageUrl: newImageUrl.trim(), isPrimary: !editingProduct?.images?.length }),
      });
      setNewImageUrl("");
      notify("Image added.");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not add image.");
    }
  }
  async function uploadProductImageFile(file: File | undefined) {
    if (!file || !editingId) return;
    setImageBusy(true);
    try {
      const payload = await prepareProductImageUpload(file);
      await api(`/v1/merchant/products/${editingId}/images/upload`, {
        method: "POST",
        body: JSON.stringify({ ...payload, isPrimary: !editingProduct?.images?.length }),
      });
      notify("Product photo uploaded and optimized.");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not upload the product photo.");
    } finally {
      setImageBusy(false);
    }
  }
  async function removeProductImage(imageId: string) {
    try {
      await api(`/v1/merchant/product-images/${imageId}`, { method: "DELETE" });
      notify("Image removed.");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not remove image.");
    }
  }
  async function archiveProduct(product: MenuProduct) {
    try {
      await api(`/v1/merchant/products/${product.id}/archive`, { method: "POST" });
      notify(`${product.displayName} archived.`);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not archive the product.");
    }
  }
  async function restoreProduct(product: MenuProduct) {
    try {
      await api(`/v1/merchant/products/${product.id}/restore`, { method: "POST" });
      notify(`${product.displayName} restored.`);
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not restore the product.");
    }
  }
  async function runBulkImport(event: React.FormEvent) {
    event.preventDefault();
    let parsed: Array<Record<string, unknown>>;
    try {
      parsed = JSON.parse(bulkText);
    } catch {
      return notify("Bulk import must be a JSON array of product rows.");
    }
    if (!Array.isArray(parsed) || parsed.length === 0) return notify("Bulk import needs at least one product row.");
    setBulkBusy(true);
    try {
      const items = (parsed as Array<Record<string, unknown>>).map((row) => ({
        displayName: String(row.displayName ?? ""),
        basePriceMinor: Number(row.basePriceMinor ?? 0),
        currency: String(row.currency ?? "ETB"),
        categoryId: typeof row.categoryId === "string" ? row.categoryId : undefined,
        sku: typeof row.sku === "string" ? row.sku : undefined,
        description: typeof row.description === "string" ? row.description : undefined,
        imageUrl: typeof row.imageUrl === "string" ? row.imageUrl : undefined,
        initialStock: typeof row.initialStock === "number" ? row.initialStock : undefined,
      }));
      const result = await api<{ created: number; failed: Array<{ displayName: string; error: string }> }>("/v1/merchant/products/bulk", {
        method: "POST",
        body: JSON.stringify({ items }),
      });
      notify(`Imported ${result.created} products${result.failed && result.failed.length ? `; ${result.failed.length} failed` : ""}.`);
      setBulkText("");
      await load();
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not run the bulk import.");
    } finally {
      setBulkBusy(false);
    }
  }
  async function exportMenu() {
    try {
      const result = await api<{ items: Array<Record<string, unknown>> }>("/v1/merchant/products/export");
      const blob = new Blob([JSON.stringify(result.items, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "merchant-menu-export.json";
      anchor.click();
      URL.revokeObjectURL(url);
      notify(`Exported ${result.items.length} products.`);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not export the menu.");
    }
  }
  async function createMenuQr(event: React.FormEvent) {
    event.preventDefault();
    setQrBusy(true);
    try {
      const created = await api<{ id: string; code: string }>("/v1/merchant/menu-qr", {
        method: "POST",
        body: JSON.stringify({
          label: qrLabel.trim() || undefined,
          locationId: qrLocationId,
          fulfillmentMode: qrMode,
          ...(qrMode === "table" ? { tableLabel: qrTableLabel.trim() } : {}),
        }),
      });
      notify(`QR code created: ${created.code}`);
      setQrLabel("");
      setQrTableLabel("");
      const qr = await api<{ items: MenuQrRow[] }>("/v1/merchant/menu-qr").catch(() => ({ items: [] as MenuQrRow[] }));
      setQrCodes(qr.items ?? []);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not create QR code.");
    } finally {
      setQrBusy(false);
    }
  }
  async function setMenuQrActive(qr: MenuQrRow, isActive: boolean) {
    try {
      await api(`/v1/merchant/menu-qr/${qr.id}`, { method: "PATCH", body: JSON.stringify({ isActive }) });
      const result = await api<{ items: MenuQrRow[] }>("/v1/merchant/menu-qr");
      setQrCodes(result.items);
      notify(isActive ? "Menu QR code reactivated." : "Menu QR code disabled.");
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "Could not update the menu QR code.");
    }
  }
  const flatCategories = menu?.categories ?? [];
  const orderedCategories = useMemo(() => orderCategoriesByTree(flatCategories), [menu]);
  const categoriesById = useMemo(() => new Map(flatCategories.map((category) => [category.id, category.displayName])), [menu]);
  const productCountsByCategory = useMemo(() => getCategoryProductCounts(flatCategories, menu?.products ?? []), [menu]);
  const selectedCategory = menu?.categories.find((category) => category.id === selectedCategoryId) ?? null;
  const selectedSubtree = selectedCategoryId === "all" ? null : getCategorySubtreeIds(flatCategories, selectedCategoryId);
  const visibleProducts = (menu?.products ?? []).filter((product) => {
    const matchesCategory = selectedSubtree === null || (product.categoryId !== null && selectedSubtree.has(product.categoryId));
    const matchesSearch = product.displayName.toLowerCase().includes(productSearch.trim().toLowerCase());
    return matchesCategory && matchesSearch;
  });
  const editingProduct = menu?.products.find((product) => product.id === editingId) ?? null;
  const editingCategory = menu?.categories.find((category) => category.id === editingCategoryId) ?? null;
  return (
    <div className="menu-layout category-management-layout">
      {" "}
      <aside className="side-stack">
        {" "}
        <section className="panel category-create-panel">
          {" "}
          <p className="eyebrow">STORE CATEGORIES</p>
          <h2>Create a category</h2> <p className="muted">Organize your storefront menu into easy-to-browse sections.</p>{" "}
          <form className="stack" onSubmit={createCategory}>
            {" "}
            <label>
              Category name
              <input
                value={categoryName}
                onChange={(event) => setCategoryName(event.target.value)}
                placeholder="e.g. Electronics"
                maxLength={80}
                required
              />
            </label>{" "}
            <label>
              Description
              <textarea
                value={categoryDescription}
                onChange={(event) => setCategoryDescription(event.target.value)}
                placeholder="A short description for shoppers"
                maxLength={500}
                rows={3}
              />
            </label>{" "}
            <label>
              Parent category
              <select value={categoryParentId} onChange={(event) => setCategoryParentId(event.target.value)}>
                <option value="">No parent (top level)</option>
                {orderedCategories.map(({ category, depth }) => (
                  <option key={category.id} value={category.id}>{`${"— ".repeat(depth)}${category.displayName}`}</option>
                ))}
              </select>
            </label>{" "}
            <button disabled={!categoryName.trim()}>+ Create category</button>{" "}
          </form>{" "}
          {editingCategory ? (
            <div className="category-edit-panel">
              {" "}
              <div className="panel-head">
                <div>
                  <p className="eyebrow">EDIT CATEGORY</p>
                  <h3>{editingCategory.displayName}</h3>
                </div>
                <button
                  className="ghost"
                  type="button"
                  onClick={() => {
                    setEditingCategoryId(null);
                    setCategoryDraft(null);
                  }}
                >
                  Close
                </button>
              </div>{" "}
              <form className="stack" onSubmit={saveCategoryEdit}>
                {" "}
                <label>
                  Name
                  <input
                    value={categoryDraft?.displayName ?? ""}
                    onChange={(event) =>
                      setCategoryDraft((current) => (current ? { ...current, displayName: event.target.value } : current))
                    }
                    required
                  />
                </label>{" "}
                <label>
                  Parent
                  <select
                    value={categoryDraft?.parentId ?? ""}
                    onChange={(event) => setCategoryDraft((current) => (current ? { ...current, parentId: event.target.value } : current))}
                  >
                    <option value="">No parent</option>
                    {orderedCategories
                      .filter(({ category }) => !getCategorySubtreeIds(flatCategories, editingCategory.id).has(category.id))
                      .map(({ category, depth }) => (
                        <option key={category.id} value={category.id}>{`${"— ".repeat(depth)}${category.displayName}`}</option>
                      ))}
                  </select>
                </label>{" "}
                <label>
                  Description
                  <input
                    value={categoryDraft?.description ?? ""}
                    onChange={(event) =>
                      setCategoryDraft((current) => (current ? { ...current, description: event.target.value } : current))
                    }
                    maxLength={500}
                  />
                </label>{" "}
                <label>
                  Sort order
                  <input
                    value={categoryDraft?.sortOrder ?? "0"}
                    onChange={(event) => setCategoryDraft((current) => (current ? { ...current, sortOrder: event.target.value } : current))}
                    type="number"
                    min={0}
                  />
                </label>{" "}
                <button disabled={savingCategory}>{savingCategory ? "Saving…" : "Save category"}</button>{" "}
              </form>{" "}
              <div className="category-attributes">
                {" "}
                <p className="eyebrow">CATEGORY ATTRIBUTES</p>{" "}
                {(editingCategory.attributeDefinitions ?? []).map((attr) => (
                  <div className="flag-row" key={attr.id}>
                    <div>
                      <strong>{attr.label}</strong>
                      <small className="block">
                        {attr.key} · {attr.fieldType}
                        {attr.isRequired ? " · required" : ""}
                        {attr.options?.length ? ` · ${attr.options.join(", ")}` : ""}
                      </small>
                    </div>
                    <button className="ghost danger" type="button" onClick={() => void removeCategoryAttribute(attr.id)}>
                      Remove
                    </button>
                  </div>
                ))}{" "}
                {!(editingCategory.attributeDefinitions ?? []).length ? <p className="muted">No attributes defined.</p> : null}{" "}
                <div className="form-grid">
                  <label>
                    Label
                    <input
                      value={attrDraft.label}
                      onChange={(event) => setAttrDraft((draft) => ({ ...draft, label: event.target.value }))}
                      placeholder="Size"
                    />
                  </label>
                  <label>
                    Key
                    <input
                      value={attrDraft.key}
                      onChange={(event) => setAttrDraft((draft) => ({ ...draft, key: event.target.value }))}
                      placeholder="size"
                    />
                  </label>
                </div>{" "}
                <div className="form-grid">
                  <label>
                    Type
                    <select
                      value={attrDraft.fieldType}
                      onChange={(event) => setAttrDraft((draft) => ({ ...draft, fieldType: event.target.value }))}
                    >
                      <option value="text">Text</option>
                      <option value="number">Number</option>
                      <option value="boolean">Boolean</option>
                      <option value="select">Select</option>
                      <option value="multiselect">Multi-select</option>
                    </select>
                  </label>
                  <label>
                    Options
                    <input
                      value={attrDraft.options}
                      onChange={(event) => setAttrDraft((draft) => ({ ...draft, options: event.target.value }))}
                      placeholder="S, M, L"
                    />
                  </label>
                </div>{" "}
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={attrDraft.isRequired}
                    onChange={(event) => setAttrDraft((draft) => ({ ...draft, isRequired: event.target.checked }))}
                  />
                  Required
                </label>{" "}
                <button type="button" className="ghost" onClick={() => void addCategoryAttribute(editingCategory.id)}>
                  Add attribute
                </button>{" "}
              </div>{" "}
            </div>
          ) : null}{" "}
          <p className="fine-print">{menu?.categories.length ?? 0} categories on your storefront.</p>{" "}
        </section>{" "}
      </aside>{" "}
      <section className="panel category-browser-panel">
        {" "}
        <div className="panel-head">
          <div>
            <p className="eyebrow">CATALOGUE</p>
            <h2>
              Menu categories <span className="category-total">{menu?.categories.length ?? 0}</span>
            </h2>
          </div>
          <div className="toolbar-inline">
            <a
              className="ghost"
              href={`/store/${encodeURIComponent(me.merchant.storefrontSlug || me.merchant.id)}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              View storefront
            </a>
            <button className="ghost" onClick={() => void load()}>
              Refresh
            </button>
          </div>
        </div>{" "}
        <div className="menu-workspace">
          <div className="menu-categories-pane">
            <div className="panel-head"><div><p className="eyebrow">CATEGORY TREE</p><h3>Categories</h3></div></div>
        <div className="category-tabs menu-category-list" role="group" aria-label="Filter products by category">
          {" "}
          <button
            type="button"
            aria-pressed={selectedCategoryId === "all"}
            className={selectedCategoryId === "all" ? "category-tab active" : "category-tab"}
            onClick={() => setSelectedCategoryId("all")}
          >
            <span>All products</span>
            <small>{menu?.products.length ?? 0}</small>
          </button>{" "}
          {orderedCategories.map(({ category, depth }) => (
            <div
              className="category-tree-row"
              key={category.id}
              style={{ paddingInlineStart: `${depth * 18}px` }}
              draggable
              onDragStart={(event) => {
                setDraggedCategoryId(category.id);
                event.dataTransfer.setData("text/plain", category.id);
              }}
              onDragEnd={() => setDraggedCategoryId(null)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                const sourceId = event.dataTransfer.getData("text/plain") || draggedCategoryId;
                if (sourceId) void reorderCategories(sourceId, category.id);
              }}
            >
              {" "}
              <button
                type="button"
                aria-pressed={selectedCategoryId === category.id}
                className={selectedCategoryId === category.id ? "category-tab active" : "category-tab"}
                onClick={() => setSelectedCategoryId(category.id)}
              >
                <span>{category.displayName}</span>
                <small>{productCountsByCategory.get(category.id) ?? 0}</small>
              </button>{" "}
              <button
                type="button"
                className="ghost category-tree-action"
                title="Add a child category"
                onClick={() => {
                  setCategoryParentId(category.id);
                  setCategoryName("");
                }}
              >
                + child
              </button>{" "}
              <button type="button" className="ghost category-tree-action" onClick={() => void toggleCategoryActive(category)}>
                {category.isActive ? "Hide" : "Show"}
              </button>{" "}
              <button type="button" className="ghost category-tree-action" onClick={() => void startEditCategory(category)}>
                Edit
              </button>{" "}
              <button type="button" className="ghost danger category-tree-action" onClick={() => void archiveCategory(category)}>
                Archive
              </button>{" "}
              {draggedCategoryId === category.id ? <span className="muted">Moving…</span> : null}{" "}
            </div>
          ))}{" "}
        </div>{" "}
          </div>
          <div className="menu-products-pane">
        {archiveCategoryId ? (
          <div className="category-move-panel" role="group" aria-label="Move category contents before archiving">
            {" "}
            <div>
              <strong>
                Move contents before archiving {menu?.categories.find((category) => category.id === archiveCategoryId)?.displayName}
              </strong>
              <p className="muted">Products and child categories need a destination. Choose a category or move them to the top level.</p>
            </div>{" "}
            <label>
              Move to
              <select value={archiveMoveTarget} onChange={(event) => setArchiveMoveTarget(event.target.value)}>
                <option value="">Top level / uncategorised</option>
                {orderedCategories
                  .filter(({ category }) => !getCategorySubtreeIds(flatCategories, archiveCategoryId).has(category.id))
                  .map(({ category, depth }) => (
                    <option key={category.id} value={category.id}>{`${"— ".repeat(depth)}${category.displayName}`}</option>
                  ))}
              </select>
            </label>{" "}
            <div className="toolbar-inline">
              <button type="button" onClick={() => void moveContentsAndArchive()}>
                Move and archive
              </button>
              <button type="button" className="ghost" onClick={() => setArchiveCategoryId(null)}>
                Cancel
              </button>
            </div>{" "}
          </div>
        ) : null}{" "}
        <div className="selected-category-summary">
          {" "}
          <div>
            <div className="selected-category-title">
              <h3>{selectedCategory?.displayName ?? "All menu items"}</h3>
              {selectedCategory ? (
                <span className={selectedCategory.isActive ? "category-status" : "category-status inactive"}>
                  {selectedCategory.isActive ? "Active" : "Archived"}
                </span>
              ) : null}
            </div>{" "}
            <p>
              {selectedCategory?.description ||
                (selectedCategory
                  ? "Products shoppers can find in this category."
                  : "Browse and manage every product in your storefront menu.")}
            </p>{" "}
            <small>
              {selectedCategory
                ? `${productCountsByCategory.get(selectedCategory.id) ?? 0} products`
                : `${menu?.products.length ?? 0} products across all categories`}
            </small>{" "}
          </div>{" "}
          {selectedCategory ? (
            <div className="category-actions">
              <button className="ghost" type="button" onClick={() => void startEditCategory(selectedCategory)}>
                Edit category
              </button>
              <button className="ghost danger" type="button" onClick={() => void archiveCategory(selectedCategory)}>
                Archive
              </button>
            </div>
          ) : null}{" "}
        </div>{" "}
        <div className="category-products-head">
          <div>
            <h3>Products in {selectedCategory?.displayName ?? "your menu"}</h3>
            <p>
              {visibleProducts.length} of{" "}
              {selectedCategory ? (productCountsByCategory.get(selectedCategory.id) ?? 0) : (menu?.products.length ?? 0)} products
            </p>
          </div>
          <input
            className="product-search"
            type="search"
            value={productSearch}
            onChange={(event) => setProductSearch(event.target.value)}
            placeholder="Search products"
            aria-label="Search products"
          />
        </div>{" "}
        {loading ? (
          <p className="muted">Loading menu…</p>
        ) : error ? (
          <p className="form-error">{error}</p>
        ) : menu && menu.products.length > 0 ? (
          <div className="product-card-grid">
            {" "}
            {visibleProducts.map((product) => {
              const image = product.images?.find((item) => item.isPrimary)?.imageUrl ?? product.images?.[0]?.imageUrl ?? product.imageUrl;
              const imageUrl = image && image.startsWith("/") ? `${apiBaseUrl().replace(/\/$/, "")}${image}` : image;
              return (
                <article key={product.id} className="product-card">
                  {imageUrl ? <img className="product-card-photo" src={imageUrl} alt="" loading="lazy" /> : <div className="product-card-photo-empty" aria-hidden="true">▧</div>}
                  <div className="product-card-body">
                    <div className="product-card-top">
                      <strong>{product.displayName}</strong>
                      <span className="product-card-price">{money(product.basePriceMinor, product.currency)}</span>
                    </div>
                    <p className="product-card-meta">{categoriesById.get(product.categoryId ?? "") ?? "Uncategorised"} · prep {product.prepMinutes} min · stock {product.quantityAvailable}</p>
                    <div className="product-card-footer">
                      <label className="availability-switch">
                        <input type="checkbox" checked={product.isAvailable} onChange={() => void toggleProduct(product)} aria-label={`Set ${product.displayName} availability`} />
                        <span>{product.isAvailable ? "Available" : "Hidden"}</span>
                      </label>
                      <div className="toolbar-inline">
                        <button className="ghost" type="button" onClick={() => void startEdit(product)}>{editingId === product.id ? "Close" : "Edit"}</button>
                        {product.archivedAt ? <button className="ghost" type="button" onClick={() => void restoreProduct(product)}>Restore</button> : <button className="ghost danger" type="button" onClick={() => void archiveProduct(product)}>Archive</button>}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}{" "}
            {!visibleProducts.length ? (
              <div className="empty category-empty">
                <h3>No products here yet</h3>
                <p>Add a product or choose another category.</p>
              </div>
            ) : null}{" "}
            {editingProduct && visibleProducts.some((product) => product.id === editingProduct.id) ? (
              <div className="order-drawer-backdrop" role="dialog" aria-modal="true" aria-label="Edit product" onClick={() => { setEditingId(null); setEdit(null); }}>
                <section className="panel stack order-drawer product-editor-drawer" onClick={(event) => event.stopPropagation()}>
                {" "}
                <div className="panel-head">
                  {" "}
                  <div>
                    <p className="eyebrow">EDIT PRODUCT</p>
                    <h2>{editingProduct.displayName}</h2>
                  </div>{" "}
                  <button
                    className="ghost"
                    onClick={() => {
                      setEditingId(null);
                      setEdit(null);
                    }}
                  >
                    Close
                  </button>{" "}
                </div>{" "}
                <form className="stack" onSubmit={saveEdit}>
                  <p className="eyebrow">BASICS</p>
                  <h3>Basics</h3>
                  {" "}
                  <label>
                    Name
                    <input
                      value={edit?.displayName ?? ""}
                      onChange={(event) => setEdit((current) => (current ? { ...current, displayName: event.target.value } : current))}
                      minLength={2}
                      maxLength={160}
                      required
                    />
                  </label>{" "}
                  <label>
                    Description
                    <textarea
                      value={edit?.description ?? ""}
                      onChange={(event) => setEdit((current) => (current ? { ...current, description: event.target.value } : current))}
                      rows={3}
                      maxLength={2000}
                    />
                  </label>{" "}
                  <div className="form-grid">
                    {" "}
                    <label>
                      Price (ETB)
                      <input
                        value={edit?.basePriceMinor ?? ""}
                        onChange={(event) => setEdit((current) => (current ? { ...current, basePriceMinor: event.target.value } : current))}
                        inputMode="decimal"
                        required
                      />
                    </label>{" "}
                    <label>
                      Compare-at price (ETB)
                      <input
                        value={edit?.compareAtPriceMinor ?? ""}
                        onChange={(event) =>
                          setEdit((current) => (current ? { ...current, compareAtPriceMinor: event.target.value } : current))
                        }
                        inputMode="decimal"
                        placeholder="Optional"
                      />
                    </label>{" "}
                  </div>{" "}
                  <div className="form-grid">
                    {" "}
                    <label>
                      Prep minutes
                      <input
                        value={edit?.prepMinutes ?? "0"}
                        onChange={(event) => setEdit((current) => (current ? { ...current, prepMinutes: event.target.value } : current))}
                        type="number"
                        min={0}
                      />
                    </label>{" "}
                    <label>
                      Brand
                      <input
                        value={edit?.brand ?? ""}
                        onChange={(event) => setEdit((current) => (current ? { ...current, brand: event.target.value } : current))}
                        maxLength={120}
                      />
                    </label>{" "}
                  </div>{" "}
                  <div className="form-grid">
                    {" "}
                    <label>
                      Category
                      <select
                        value={edit?.categoryId ?? ""}
                        onChange={(event) => setEdit((current) => (current ? { ...current, categoryId: event.target.value } : current))}
                      >
                        <option value="">Uncategorised</option>
                        {menu?.categories.map((category) => (
                          <option key={category.id} value={category.id}>
                            {category.parentId ? `? ${category.displayName}` : category.displayName}
                          </option>
                        ))}
                      </select>
                    </label>{" "}
                    <div className="stack" style={{ gap: "0.3rem" }}>
                      <p className="eyebrow">AVAILABILITY</p>
                      <span>Availability</span>
                      <div className="stack" style={{ flexDirection: "row", gap: "0.5rem" }}>
                        <button
                          type="button"
                          className={edit?.isAvailable ? "toggle on" : "toggle"}
                          onClick={() => setEdit((current) => (current ? { ...current, isAvailable: true } : current))}
                        >
                          Available
                        </button>
                        <button
                          type="button"
                          className={!edit?.isAvailable ? "toggle on" : "toggle"}
                          onClick={() => setEdit((current) => (current ? { ...current, isAvailable: false } : current))}
                        >
                          Hidden
                        </button>
                      </div>
                    </div>{" "}
                  </div>{" "}
                  <label>
                    Primary image URL
                    <input
                      value={edit?.imageUrl ?? ""}
                      onChange={(event) => setEdit((current) => (current ? { ...current, imageUrl: event.target.value } : current))}
                      maxLength={2000000}
                      placeholder="https://... or pick file below"
                    />
                  </label>{" "}
                  <label>
                    Attributes (JSON)
                    <textarea
                      value={edit?.attributesJson ?? "{}"}
                      onChange={(event) => setEdit((current) => (current ? { ...current, attributesJson: event.target.value } : current))}
                      rows={3}
                    />
                  </label>{" "}
                  <button disabled={creating}>{creating ? "Saving?" : "Save product"}</button>{" "}
                </form>{" "}
                <section className="panel stack">
                  <div className="panel-head"><div><p className="eyebrow">CUSTOMER APP PREVIEW</p><h3>How customers see it</h3></div></div>
                  <div className="product-preview-card" style={{maxWidth:320}}>
                    {(() => { const img = edit?.imageUrl || (editingProduct.images?.find((i)=>i.isPrimary)?.imageUrl ?? editingProduct.images?.[0]?.imageUrl ?? ""); const src = img && img.startsWith("/") ? `${apiBaseUrl().replace(/\/$/, "")}${img}` : img; return src ? <img src={src} alt="" /> : <div className="preview-photo-empty">No photo</div>; })()}
                    <div className="preview-body">
                      <strong>{edit?.displayName || editingProduct.displayName}</strong>
                      <span className="product-card-price">{money(Math.round(Number(edit?.basePriceMinor || 0) * 100), editingProduct.currency)}</span>
                      <p className="product-card-meta">{edit?.description || "No description yet."}</p>
                      <small className="muted">{edit?.isAvailable ? "Available for customers" : "Hidden from customers"}</small>
                    </div>
                  </div>
                </section>
                <section className="panel stack">
                  {" "}
                  <div className="panel-head">
                    <div>
                      <p className="eyebrow">PHOTOS</p>
                      <h3>Photos</h3>
                    </div>
                  </div>{" "}
                  <div className="stack">
                    {(editingProduct.images ?? []).map((img) => (
                      <div className="flag-row" key={img.id}>
                        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                          {img.imageUrl ? (
                            <img
                              src={img.imageUrl}
                              alt={img.altText ?? "Product image"}
                              style={{ width: 52, height: 52, objectFit: "cover", borderRadius: 10, border: "1px solid #eee" }}
                            />
                          ) : null}
                          <small style={{ wordBreak: "break-all" }}>
                            {img.isPrimary ? "Primary ? " : ""}
                            {img.imageUrl.startsWith("data:") ? "Uploaded image" : img.imageUrl}
                          </small>
                        </div>
                        <button className="ghost danger" type="button" onClick={() => void removeProductImage(img.id)}>
                          Remove
                        </button>
                      </div>
                    ))}
                    {!(editingProduct.images ?? []).length ? <p className="muted">No gallery images yet.</p> : null}
                  </div>{" "}
                  <div className="inline-form">
                    <input
                      value={newImageUrl.startsWith("data:") ? "" : newImageUrl}
                      onChange={(event) => setNewImageUrl(event.target.value)}
                      placeholder="https://image-url"
                      maxLength={2000000}
                    />
                    <button type="button" className="ghost" onClick={() => void addProductImage()}>
                      Add image
                    </button>
                  </div>{" "}
                  <label
                    className="ghost"
                    style={{
                      display: "inline-block",
                      cursor: imageBusy ? "progress" : "pointer",
                      width: "fit-content",
                      opacity: imageBusy ? 0.6 : 1,
                    }}
                  >
                    {imageBusy ? "Uploading…" : "Upload image file"}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={imageBusy}
                      style={{ display: "none" }}
                      onChange={(event) => {
                        void uploadProductImageFile(event.target.files?.[0]);
                        event.target.value = "";
                      }}
                    />
                  </label>{" "}
                  <small className="muted">Files are resized to at most 1600px and converted to WebP by the server.</small>{" "}
                </section>{" "}
                <section className="panel stack">
                  {" "}
                  <div className="panel-head">
                    <div>
                      <p className="eyebrow">OPTIONS</p>
                      <h2>Variants & customisations</h2>
                    </div>
                  </div>{" "}
                  <p className="muted">
                    Sizes, packs and customisation extras with price adjustments. Customers pick one option per line at checkout.
                  </p>{" "}
                  <div className="inline-form">
                    {" "}
                    <select value={selectedOptionTemplateId} onChange={(event) => setSelectedOptionTemplateId(event.target.value)}>
                      {" "}
                      <option value="">Apply a saved option template</option>{" "}
                      {optionTemplates.map((template) => (
                        <option key={template.id} value={template.id}>
                          {template.displayName}
                        </option>
                      ))}{" "}
                    </select>{" "}
                    <button type="button" className="ghost" disabled={!selectedOptionTemplateId} onClick={() => void applyOptionTemplate()}>
                      Apply to product
                    </button>{" "}
                    <button
                      type="button"
                      className="ghost"
                      disabled={!selectedOptionTemplateId}
                      onClick={() => void updateOptionTemplate()}
                    >
                      Update template from this product
                    </button>{" "}
                  </div>{" "}
                  {optionGroups.length === 0 ? (
                    <p className="muted">No option groups for this product yet.</p>
                  ) : (
                    optionGroups.map((group) => (
                      <div className="stack option-group-card" key={group.id}>
                        {" "}
                        <div className="order-head">
                          {" "}
                          <div className="option-group-settings">
                            {" "}
                            <label>
                              Group name
                              <input
                                defaultValue={group.displayName}
                                maxLength={120}
                                onBlur={(event) => {
                                  if (event.target.value.trim() && event.target.value.trim() !== group.displayName)
                                    void updateOptionGroup(group.id, { displayName: event.target.value.trim() });
                                }}
                              />
                            </label>{" "}
                            <label>
                              Description
                              <input
                                defaultValue={group.description ?? ""}
                                maxLength={500}
                                onBlur={(event) => {
                                  const value = event.target.value.trim() || null;
                                  if (value !== (group.description ?? null)) void updateOptionGroup(group.id, { description: value });
                                }}
                              />
                            </label>{" "}
                            <label>
                              Selection
                              <select
                                value={group.selectionType}
                                onChange={(event) => {
                                  const selectionType = event.target.value as "single" | "multi";
                                  void updateOptionGroup(
                                    group.id,
                                    selectionType === "single"
                                      ? { selectionType, minSelections: Math.min(1, group.minSelections), maxSelections: 1 }
                                      : { selectionType, minSelections: group.isRequired ? 1 : 0, maxSelections: 20 },
                                  );
                                }}
                              >
                                <option value="single">Single choice</option>
                                <option value="multi">Multiple choices</option>
                              </select>
                            </label>{" "}
                            <label className="check-row">
                              <input
                                type="checkbox"
                                checked={group.isRequired}
                                onChange={(event) =>
                                  void updateOptionGroup(group.id, {
                                    isRequired: event.target.checked,
                                    minSelections: event.target.checked ? Math.max(1, group.minSelections) : group.minSelections,
                                  })
                                }
                              />
                              Required
                            </label>{" "}
                            {group.selectionType === "multi" ? (
                              <>
                                <label>
                                  Minimum
                                  <input
                                    type="number"
                                    min={0}
                                    max={20}
                                    defaultValue={group.minSelections}
                                    onBlur={(event) => void updateOptionGroup(group.id, { minSelections: Number(event.target.value) })}
                                  />
                                </label>
                                <label>
                                  Maximum
                                  <input
                                    type="number"
                                    min={1}
                                    max={20}
                                    defaultValue={group.maxSelections}
                                    onBlur={(event) => void updateOptionGroup(group.id, { maxSelections: Number(event.target.value) })}
                                  />
                                </label>
                              </>
                            ) : null}{" "}
                          </div>{" "}
                        </div>{" "}
                        <div className="stack">
                          {" "}
                          {group.options.map((option) => (
                            <div className="flag-row" key={option.id}>
                              {" "}
                              <div className="option-fields">
                                {" "}
                                <label>
                                  Name
                                  <input
                                    defaultValue={option.displayName}
                                    maxLength={120}
                                    onBlur={(event) => {
                                      if (event.target.value.trim() && event.target.value.trim() !== option.displayName)
                                        void updateOption(option.id, { displayName: event.target.value.trim() });
                                    }}
                                  />
                                </label>{" "}
                                <label>
                                  Description
                                  <input
                                    defaultValue={option.description ?? ""}
                                    maxLength={500}
                                    onBlur={(event) => {
                                      const value = event.target.value.trim() || null;
                                      if (value !== (option.description ?? null)) void updateOption(option.id, { description: value });
                                    }}
                                  />
                                </label>{" "}
                                <label className="check-row">
                                  <input
                                    type="checkbox"
                                    checked={option.isPaidExtra}
                                    onChange={(event) =>
                                      void updateOption(option.id, {
                                        isPaidExtra: event.target.checked,
                                        ...(event.target.checked ? {} : { priceDeltaMinor: 0 }),
                                      })
                                    }
                                  />
                                  Paid extra
                                </label>{" "}
                                <label>
                                  Extra price (ETB)
                                  <input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    disabled={!option.isPaidExtra}
                                    defaultValue={(option.priceDeltaMinor / 100).toFixed(2)}
                                    onBlur={(event) =>
                                      void updateOption(option.id, {
                                        priceDeltaMinor: Math.round(Number(event.target.value) * 100),
                                        isPaidExtra: true,
                                      })
                                    }
                                  />
                                </label>{" "}
                                <label className="check-row">
                                  <input
                                    type="checkbox"
                                    checked={option.isDefault}
                                    onChange={(event) => void updateOption(option.id, { isDefault: event.target.checked })}
                                  />
                                  Default
                                </label>{" "}
                              </div>{" "}
                              <div className="actions">
                                {" "}
                                <button className="ghost" onClick={() => void toggleOption(option.id, !option.isAvailable)}>
                                  {option.isAvailable ? "Available" : "Hidden"}
                                </button>{" "}
                                <button className="ghost danger" onClick={() => void deleteOption(option.id)}>
                                  Delete
                                </button>{" "}
                              </div>{" "}
                            </div>
                          ))}{" "}
                          {group.options.length === 0 ? <p className="muted">No options in this group yet.</p> : null}{" "}
                        </div>{" "}
                        <form className="inline-form" onSubmit={(event) => void createOption(group.id, event)}>
                          {" "}
                          <input
                            value={optionName}
                            onChange={(event) => setOptionName(event.target.value)}
                            placeholder="Large"
                            maxLength={120}
                          />{" "}
                          <input
                            value={optionDescription}
                            onChange={(event) => setOptionDescription(event.target.value)}
                            placeholder="Option description"
                            maxLength={500}
                          />{" "}
                          <label className="check-row">
                            <input
                              type="checkbox"
                              checked={optionPaidExtra}
                              onChange={(event) => setOptionPaidExtra(event.target.checked)}
                            />
                            Paid extra
                          </label>{" "}
                          {optionPaidExtra ? (
                            <input
                              value={optionPriceDelta}
                              onChange={(event) => setOptionPriceDelta(event.target.value)}
                              placeholder="Price in ETB"
                              inputMode="decimal"
                            />
                          ) : null}{" "}
                          <label className="check-row">
                            <input type="checkbox" checked={optionDefault} onChange={(event) => setOptionDefault(event.target.checked)} />
                            Default
                          </label>{" "}
                          <button disabled={busyOption || !optionName.trim()}>Add option</button>{" "}
                        </form>{" "}
                      </div>
                    ))
                  )}{" "}
                  <form className="inline-form" onSubmit={(event) => void createOptionGroup(event)}>
                    {" "}
                    <input
                      value={optionGroupName}
                      onChange={(event) => setOptionGroupName(event.target.value)}
                      placeholder="Size"
                      maxLength={120}
                    />{" "}
                    <input
                      value={optionGroupDescription}
                      onChange={(event) => setOptionGroupDescription(event.target.value)}
                      placeholder="Customer-facing description (optional)"
                      maxLength={500}
                    />{" "}
                    <select
                      value={newGroupSelectionType}
                      onChange={(event) => setNewGroupSelectionType(event.target.value as "single" | "multi")}
                    >
                      <option value="single">Single choice</option>
                      <option value="multi">Multiple choices</option>
                    </select>{" "}
                    <label className="check-row">
                      <input type="checkbox" checked={newGroupRequired} onChange={(event) => setNewGroupRequired(event.target.checked)} />
                      Required
                    </label>{" "}
                    {newGroupSelectionType === "multi" ? (
                      <>
                        <input
                          aria-label="Minimum selections"
                          type="number"
                          min={0}
                          max={20}
                          value={newGroupMin}
                          onChange={(event) => setNewGroupMin(event.target.value)}
                          placeholder="Min"
                        />
                        <input
                          aria-label="Maximum selections"
                          type="number"
                          min={1}
                          max={20}
                          value={newGroupMax}
                          onChange={(event) => setNewGroupMax(event.target.value)}
                          placeholder="Max"
                        />
                      </>
                    ) : null}{" "}
                    <button disabled={!optionGroupName.trim()}>Add group</button>{" "}
                  </form>{" "}
                  {optionGroups.length ? (
                    <div className="inline-form">
                      {" "}
                      <input
                        value={optionTemplateName}
                        onChange={(event) => setOptionTemplateName(event.target.value)}
                        placeholder="Reusable template name"
                        maxLength={120}
                      />{" "}
                      <input
                        value={optionTemplateDescription}
                        onChange={(event) => setOptionTemplateDescription(event.target.value)}
                        placeholder="Template note (optional)"
                        maxLength={500}
                      />{" "}
                      <button
                        type="button"
                        className="ghost"
                        disabled={!optionTemplateName.trim()}
                        onClick={() => void saveOptionTemplate()}
                      >
                        Save current options as template
                      </button>{" "}
                    </div>
                  ) : null}{" "}
                </section>{" "}
              </section>
              </div>
            ) : null}{" "}
          </div>
        ) : (
          <div className="empty">
            <h3>No products yet</h3>
            <p>Add the first item using the form.</p>
          </div>
        )}{" "}
                </div>
        </div>
</section>{" "}
      <aside className="side-stack category-extra-panels">
        {" "}
        <section className="panel">
          {" "}
          <p className="eyebrow">NEW PRODUCT</p>
          <h2>Add to menu</h2>{" "}
          <form className="stack" onSubmit={createProduct}>
            {" "}
            <label>
              Name
              <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={160} placeholder="Chicken tibs" />
            </label>{" "}
            <div className="form-grid">
              {" "}
              <label>
                Price (ETB)
                <input value={price} onChange={(event) => setPrice(event.target.value)} inputMode="decimal" required placeholder="240.00" />
              </label>{" "}
              <label>
                Opening stock
                <input value={stock} onChange={(event) => setStock(event.target.value)} type="number" min={0} />
              </label>{" "}
            </div>{" "}
            <label>
              Category
              <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
                <option value="">Uncategorised</option>
                {menu?.categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.displayName}
                  </option>
                ))}
              </select>
            </label>{" "}
            <button disabled={creating}>{creating ? "Adding…" : "Add product"}</button>{" "}
          </form>{" "}
        </section>{" "}
        <section className="panel">
          {" "}
          <p className="eyebrow">DIGITAL MENU / QR</p>
          <h2>QR codes</h2>{" "}
          <p className="muted">
            Publish a location-bound digital menu for table service or pickup. Customers scan it, customize products, and send orders into
            your existing order queue.
          </p>{" "}
          <form className="stack" onSubmit={(event) => void createMenuQr(event)}>
            {" "}
            <label>
              Order mode
              <select value={qrMode} onChange={(event) => setQrMode(event.target.value as "pickup" | "table")}>
                {" "}
                <option value="pickup">Pickup / counter collection</option> <option value="table">Table service</option>{" "}
              </select>
            </label>{" "}
            <label>
              Business location
              <select value={qrLocationId} onChange={(event) => setQrLocationId(event.target.value)} required>
                {" "}
                {me.locations
                  .filter((location) => location.isActive)
                  .map((location) => (
                    <option key={location.id} value={location.id}>
                      {location.name}
                    </option>
                  ))}{" "}
              </select>
            </label>{" "}
            {qrMode === "table" ? (
              <label>
                Table label
                <input
                  value={qrTableLabel}
                  onChange={(event) => setQrTableLabel(event.target.value)}
                  required
                  maxLength={48}
                  placeholder="Table A3"
                />
              </label>
            ) : null}{" "}
            <label>
              Label (optional)
              <input value={qrLabel} onChange={(e) => setQrLabel(e.target.value)} placeholder="Front counter" maxLength={120} />
            </label>{" "}
            <button disabled={qrBusy || !qrLocationId || (qrMode === "table" && !qrTableLabel.trim())}>
              {qrBusy ? "Creating…" : "Publish digital menu QR"}
            </button>{" "}
          </form>{" "}
          {qrCodes.length === 0 ? (
            <p className="muted">No QR codes yet.</p>
          ) : (
            <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
              {" "}
              {qrCodes.map((q) => (
                <li key={q.id} className="flag-row" style={{ flexWrap: "wrap", gap: 8 }}>
                  {" "}
                  <QRCodeSVG
                    id={`menu-qr-${q.id}`}
                    value={menuQrPublicUrl(q.code)}
                    size={144}
                    level="M"
                    marginSize={2}
                    title={q.label ?? (q.fulfillmentMode === "table" ? "Table-service digital menu" : "Pickup digital menu")}
                  />{" "}
                  <div style={{ flex: "1 1 200px" }}>
                    <strong>{q.label || q.tableLabel || q.code}</strong>
                    <small className="block">
                      {q.fulfillmentMode === "table" ? `Table ${q.tableLabel ?? ""}` : "Pickup menu"} ·{" "}
                      {me.locations.find((location) => location.id === q.locationId)?.name ?? "Location unavailable"}
                    </small>
                    <small className="block muted">{menuQrPublicUrl(q.code)}</small>
                  </div>{" "}
                  <button className="ghost" type="button" onClick={() => downloadMenuQr(q.id, q.code)}>
                    Download QR
                  </button>{" "}
                  <span className="tag">{q.isActive ? "Active" : "Off"}</span>{" "}
                  <button className="ghost" type="button" onClick={() => void setMenuQrActive(q, !q.isActive)}>
                    {q.isActive ? "Disable" : "Reactivate"}
                  </button>{" "}
                </li>
              ))}{" "}
            </ul>
          )}{" "}
        </section>{" "}
        <section className="panel">
          {" "}
          <p className="eyebrow">CATALOGUE OPS</p>
          <h2>Bulk import / export</h2>{" "}
          <form className="stack" onSubmit={(event) => void runBulkImport(event)}>
            {" "}
            <label>
              Bulk import (JSON array of product rows)
              <textarea
                rows={6}
                value={bulkText}
                onChange={(event) => setBulkText(event.target.value)}
                placeholder={BULK_IMPORT_PLACEHOLDER}
              />
            </label>{" "}
            <button disabled={bulkBusy}>{bulkBusy ? "Importing…" : "Run bulk import"}</button>{" "}
          </form>{" "}
          <button className="ghost" onClick={() => void exportMenu()}>
            Export menu JSON
          </button>{" "}
        </section>{" "}
      </aside>{" "}
    </div>
  );
}
