import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormSelect, Input, Textarea } from "@datam8/ui";
import type { PropertyAssignment } from "@datam8/types";
import { EditorPanelHeader } from "../common/EditorPanelHeader";
import { PropertyChips, type PropertyChipItem } from "../common/PropertyChips";
import type { FolderEntity, PropertyOption } from "../../../model-types";
import { mergeInheritedProps } from "../../../model-utils";
import { deepEqual } from "../../../../../shared/utils/deepEqual";
import { flushAutosave, resolveQueuedPersistAfterSave } from "../hooks/autosaveScheduling";
import { useErrorSurface } from "../../../../../shared/ui/ErrorSurface";
import { compactErrorMessage } from "../../../../../shared/api/errorMessage";

type FolderEditorProps = {
  selectedFolderPath: string;
  folderEntity: FolderEntity | null;
  propertyOptions: PropertyOption[];
  productOptions: string[];
  moduleOptionsByProduct: Record<string, string[]>;
  inheritedFolderProps?: PropertyAssignment[];
  onSave: (params: { relPath: string; content: any; folderPath: string; name: string }) => Promise<void>;
  registerPersist?: (persist: (() => Promise<boolean>) | null) => void;
  onDirtyChange?: (folderPath: string, dirty: boolean) => void;
  onSaveNotification?: (status: "saved" | "bulk-saved" | "failed") => void;
};

type FolderProperty = { property: string; value: string };
const PRODUCT_NONE = "__none_product__";
const MODULE_NONE = "__none_module__";

function extractFolderMeta(content: any): any | null {
  if (!content || typeof content !== "object") return null;

  const directName = typeof content?.name === "string" ? content.name.trim() : "";
  if (directName) return content;

  const folders = content?.folders;
  if (!Array.isArray(folders) || !folders.length) return null;
  const first = folders[0];
  return first && typeof first === "object" ? first : null;
}

export function FolderEditor({
  selectedFolderPath,
  folderEntity,
  propertyOptions,
  productOptions,
  moduleOptionsByProduct,
  inheritedFolderProps = [],
  onSave,
  registerPersist,
  onDirtyChange,
  onSaveNotification,
}: FolderEditorProps) {
  const { showError, clearError } = useErrorSurface();
  const [mode, setMode] = useState<"ui" | "json">("ui");
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [dataProduct, setDataProduct] = useState("");
  const [dataModule, setDataModule] = useState("");
  const [properties, setProperties] = useState<FolderProperty[]>([]);
  const [jsonText, setJsonText] = useState("");
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "error" | "success">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const baselineRef = useRef<any>(null);
  const dirtyRef = useRef(false);
  const persistInFlightRef = useRef<Promise<boolean> | null>(null);
  const persistQueuedRef = useRef(false);
  const pendingPersistReasonRef = useRef<"text-blur" | "dropdown-change" | "tab-switch" | "add-item" | "delete-item" | null>(null);
  const pendingPersistRevisionRef = useRef(0);
  const changeRevisionRef = useRef(0);
  const [changeRevision, setChangeRevision] = useState(0);
  const [persistRequestTick, setPersistRequestTick] = useState(0);

  const bumpChangeRevision = useCallback(() => {
    const next = changeRevisionRef.current + 1;
    changeRevisionRef.current = next;
    setChangeRevision(next);
  }, []);

  const markFolderDirty = useCallback(() => {
    dirtyRef.current = true;
    onDirtyChange?.(selectedFolderPath, true);
    bumpChangeRevision();
  }, [bumpChangeRevision, onDirtyChange, selectedFolderPath]);

  const currentMeta = useMemo(() => extractFolderMeta(folderEntity?.content), [folderEntity?.content]);

  const targetRelPath = useMemo(() => {
    if (folderEntity?.relPath) return folderEntity.relPath;
    const folder = selectedFolderPath ? `/${selectedFolderPath}` : "";
    return `Model${folder}/.properties.json`;
  }, [folderEntity, selectedFolderPath]);

  const moduleOptions = useMemo(
    () => (dataProduct ? moduleOptionsByProduct[dataProduct] || [] : []),
    [dataProduct, moduleOptionsByProduct],
  );

  const usedPropertyNames = useMemo(
    () => new Set(properties.map((p) => `${p?.property ?? ""}`).filter((v) => v.trim().length > 0)),
    [properties],
  );

  const inheritedPropertyChipItems = useMemo((): PropertyChipItem[] => {
    const inherited = mergeInheritedProps(inheritedFolderProps, [], properties);
    return inherited.reduce<PropertyChipItem[]>((acc, entry, idx) => {
      const property = `${entry?.property ?? ""}`;
      if (!property.trim()) return acc;
      acc.push({
        key: `inherit-${property}-${idx}`,
        property,
        value: `${entry?.value ?? ""}`,
        inherited: true,
        title: "Inherited from parent folder (add the same property to override)",
        removeKey: undefined,
      });
      return acc;
    }, []);
  }, [inheritedFolderProps, properties]);

  const localPropertyChipItems = useMemo(
    (): PropertyChipItem[] =>
      properties.reduce<PropertyChipItem[]>((acc, entry, idx) => {
        const property = `${entry?.property ?? ""}`;
        if (!property.trim()) return acc;
        acc.push({
          key: `${property}::${idx}`,
          property,
          value: `${entry?.value ?? ""}`,
          inherited: false,
          title: "Folder property",
          removeKey: idx,
        });
        return acc;
      }, []),
    [properties],
  );

  const propertyChipItems = useMemo(
    () => [...inheritedPropertyChipItems, ...localPropertyChipItems],
    [inheritedPropertyChipItems, localPropertyChipItems],
  );

  const addProperty = useCallback((property: string, value: string) => {
    markFolderDirty();
    setProperties((prev) => [...prev, { property, value }]);
  }, [markFolderDirty]);

  const removeProperty = useCallback((removeKey: number | string) => {
    const idx = Number(removeKey);
    if (!Number.isFinite(idx)) return;
    markFolderDirty();
    setProperties((prev) => prev.filter((_item, i) => i !== idx));
    pendingPersistReasonRef.current = "delete-item";
    pendingPersistRevisionRef.current = changeRevisionRef.current;
    setPersistRequestTick((value) => value + 1);
  }, [markFolderDirty]);

  const buildUiContent = useCallback(() => {
    const cleanName = name.trim();

    const folder: any = {
      ...(typeof currentMeta?.id === "number" ? { id: currentMeta.id } : {}),
      name: cleanName,
      properties: properties
        .map((item) => ({
          property: (item.property || "").trim(),
          value: (item.value || "").trim(),
        }))
        .filter((item) => item.property),
    };
    if (displayName.trim()) folder.displayName = displayName.trim();
    if (description.trim()) folder.description = description.trim();
    if (selectedFolderPath) folder.path = selectedFolderPath;
    if (dataProduct.trim()) folder.dataProduct = dataProduct.trim();
    if (dataModule.trim()) folder.dataModule = dataModule.trim();

    return folder;
  }, [currentMeta?.id, dataModule, dataProduct, description, displayName, name, properties, selectedFolderPath]);

  const saveFolder = useCallback(async (): Promise<boolean> => {
    setSaveStatus("saving");
    setSaveError(null);
    try {
      let content: any;
      if (mode === "json") {
        try {
          content = JSON.parse(jsonText);
        } catch {
          throw new Error("Please fix JSON before saving.");
        }
      } else {
        if (!name.trim()) {
          throw new Error("Folder name is required.");
        }
        content = buildUiContent();
      }

      const meta = extractFolderMeta(content);
      const folderName =
        (typeof meta?.name === "string" && meta.name.trim()) ||
        name.trim() ||
        selectedFolderPath.split("/").filter(Boolean).pop() ||
        "Folder";

      await onSave({
        relPath: targetRelPath,
        content,
        folderPath: selectedFolderPath,
        name: folderName,
      });

      baselineRef.current = content;
      dirtyRef.current = false;
      clearError("autosave:folder");
      persistQueuedRef.current = false;
      setJsonText(JSON.stringify(content, null, 2));
      onDirtyChange?.(selectedFolderPath, false);
      setSaveStatus("success");
      setTimeout(() => setSaveStatus("idle"), 1200);
      console.log(`[DataM8] Folder saved: ${selectedFolderPath}`);
      onSaveNotification?.("saved");
      return true;
    } catch (err) {
      console.error("[DataM8] Folder save failed:", err);
      const message = compactErrorMessage(err instanceof Error ? err.message : err, "Save failed.");
      setSaveStatus("error");
      setSaveError(message);
      showError("autosave:folder", { title: "Folder save failed", description: message });
      dirtyRef.current = true;
      onDirtyChange?.(selectedFolderPath, true);
      return false;
    }
  }, [buildUiContent, clearError, jsonText, mode, name, onDirtyChange, onSave, onSaveNotification, selectedFolderPath, showError, targetRelPath]);

  useEffect(() => {
    const fallbackName = selectedFolderPath.split("/").filter(Boolean).pop() || "";
    const nextName = (currentMeta?.name || fallbackName || "").trim();
    const nextDisplayName = (currentMeta?.displayName || "").trim();
    const nextDescription = (currentMeta?.description || "").trim();
    const nextProduct = (currentMeta?.dataProduct || "").trim();
    const nextModule = (currentMeta?.dataModule || "").trim();
    const nextProperties: FolderProperty[] = Array.isArray(currentMeta?.properties)
      ? currentMeta.properties
          .map((item: any) => ({
            property: typeof item?.property === "string" ? item.property : "",
            value: typeof item?.value === "string" ? item.value : "",
          }))
          .filter((item: FolderProperty) => item.property.trim().length > 0)
      : [];

    setMode("ui");
    setName(nextName);
    setDisplayName(nextDisplayName);
    setDescription(nextDescription);
    setDataProduct(nextProduct);
    setDataModule(nextModule);
    setProperties(nextProperties);
    setSaveStatus("idle");
    setSaveError(null);
    clearError("autosave:folder");

    const initialFolder: any = {
      ...(typeof currentMeta?.id === "number" ? { id: currentMeta.id } : {}),
      name: nextName,
      properties: nextProperties
        .map((item) => ({
          property: (item.property || "").trim(),
          value: (item.value || "").trim(),
        }))
        .filter((item) => item.property),
    };
    if (nextDisplayName) initialFolder.displayName = nextDisplayName;
    if (nextDescription) initialFolder.description = nextDescription;
    if (selectedFolderPath) initialFolder.path = selectedFolderPath;
    if (nextProduct) initialFolder.dataProduct = nextProduct;
    if (nextModule) initialFolder.dataModule = nextModule;

    const initialContent = initialFolder;
    baselineRef.current = initialContent;
    setJsonText(JSON.stringify(initialContent, null, 2));
    onDirtyChange?.(selectedFolderPath, false);
    dirtyRef.current = false;
    persistQueuedRef.current = false;
    pendingPersistReasonRef.current = null;
    pendingPersistRevisionRef.current = 0;
    changeRevisionRef.current = 0;
    setChangeRevision(0);
  }, [clearError, currentMeta, onDirtyChange, selectedFolderPath]);

  useEffect(() => {
    if (dataProduct && dataModule) {
      const modules = moduleOptionsByProduct[dataProduct] || [];
      if (!modules.includes(dataModule)) {
        setDataModule("");
      }
    }
  }, [dataModule, dataProduct, moduleOptionsByProduct]);

  useEffect(() => {
    if (!baselineRef.current) return;
    let dirty = false;
    if (mode === "json") {
      try {
        const parsed = JSON.parse(jsonText);
        dirty = !deepEqual(parsed, baselineRef.current);
      } catch {
        dirty = true;
      }
    } else {
      const current = buildUiContent();
      dirty = !deepEqual(current, baselineRef.current);
    }
    dirtyRef.current = dirty;
    if (!dirty) {
      persistQueuedRef.current = false;
      pendingPersistReasonRef.current = null;
      pendingPersistRevisionRef.current = 0;
      setSaveStatus("idle");
      setSaveError(null);
      clearError("autosave:folder");
      return;
    }
    bumpChangeRevision();
  }, [buildUiContent, bumpChangeRevision, clearError, jsonText, mode]);

  const persistNow = useCallback(
    async (reason: "text-blur" | "dropdown-change" | "tab-switch" | "add-item" | "delete-item"): Promise<boolean> => {
      if (!dirtyRef.current) return true;
      if (persistInFlightRef.current) {
        persistQueuedRef.current = true;
        return false;
      }
      pendingPersistReasonRef.current = null;
      pendingPersistRevisionRef.current = 0;
      const saving = (async () => {
        const saveStartedRevision = changeRevisionRef.current;
        const ok = await saveFolder();
        persistInFlightRef.current = null;
        const queued = resolveQueuedPersistAfterSave(
          persistQueuedRef.current,
          reason,
          changeRevisionRef.current,
          saveStartedRevision,
        );
        if (queued.shouldReschedule) {
          persistQueuedRef.current = false;
          dirtyRef.current = queued.dirty;
          pendingPersistReasonRef.current = queued.reason;
          pendingPersistRevisionRef.current = queued.revision;
          setPersistRequestTick((value) => value + 1);
        }
        return ok;
      })();
      persistInFlightRef.current = saving;
      try { return await saving; }
      finally { if (persistInFlightRef.current === saving) persistInFlightRef.current = null; }
    },
    [saveFolder],
  );

  const persistLatestRef = useRef(persistNow);
  persistLatestRef.current = persistNow;
  const saveNow = useCallback(
    () => flushAutosave(persistInFlightRef, () => persistLatestRef.current("tab-switch"), () => pendingPersistReasonRef.current !== null),
    [],
  );

  useEffect(() => {
    const reason = pendingPersistReasonRef.current;
    if (!reason) return;
    if (!dirtyRef.current) {
      pendingPersistReasonRef.current = null;
      pendingPersistRevisionRef.current = 0;
      return;
    }
    if (changeRevision < pendingPersistRevisionRef.current) return;
    void persistNow(reason);
  }, [changeRevision, persistNow, persistRequestTick]);

  const persistAfterStateFlush = useCallback(
    (reason: "text-blur" | "dropdown-change" | "tab-switch" | "add-item" | "delete-item") => {
      pendingPersistReasonRef.current = reason;
      pendingPersistRevisionRef.current = changeRevisionRef.current;
      setPersistRequestTick((value) => value + 1);
      // Folder properties are edited in the header, outside the body blur handler.
      // Flush after React commits the new state so the save sees the updated values.
      requestAnimationFrame(() => { void saveNow(); });
    },
    [saveNow],
  );

  useEffect(() => {
    registerPersist?.(saveNow);
    return () => {
      registerPersist?.(null);
      pendingPersistReasonRef.current = null;
      pendingPersistRevisionRef.current = 0;
    };
  }, [saveNow, registerPersist]);

  const handleTextFieldBlurCapture = useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
      if (target.closest("[data-explicit-autosave='true']")) return;
      if (target instanceof HTMLInputElement) {
        const blocked = new Set(["checkbox", "radio", "button", "submit", "reset", "file", "hidden", "color", "range"]);
        if (blocked.has((target.type || "").toLowerCase())) return;
      }
      void persistNow("text-blur");
    },
    [persistNow],
  );

  return (
    <div className="panel">
      <EditorPanelHeader
        eyebrow={targetRelPath}
        title={name || selectedFolderPath || "Folder"}
        meta={
          <PropertyChips
            className="panel__chips chips--sm"
            items={propertyChipItems}
            propertyOptions={propertyOptions}
            usedPropertyNames={usedPropertyNames}
            onAdd={(property, value) => {
              addProperty(property, value);
              persistAfterStateFlush("add-item");
            }}
            onRemove={removeProperty}
            addLabel="Add folder property"
          />
        }
        actions={null}
      />
      <div className="panel__body" onBlurCapture={handleTextFieldBlurCapture}>
        {mode === "ui" ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Folder Name</label>
                <Input
                  value={name}
                  onChange={(e) => {
                    markFolderDirty();
                    setName(e.target.value);
                  }}
                  placeholder="Folder name"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Display Name</label>
                <Input
                  value={displayName}
                  onChange={(e) => {
                    markFolderDirty();
                    setDisplayName(e.target.value);
                  }}
                  placeholder="Optional display name"
                />
              </div>
              <div className="space-y-2 col-span-2">
                <label className="text-sm font-medium">Description</label>
                <Textarea
                  value={description}
                  onChange={(e) => {
                    markFolderDirty();
                    setDescription(e.target.value);
                  }}
                  placeholder="Optional description"
                  rows={3}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Data Product</label>
                <FormSelect
                  value={dataProduct || PRODUCT_NONE}
                  onChange={(value) => {
                    const next = value === PRODUCT_NONE ? "" : (value || "");
                    markFolderDirty();
                    setDataProduct(next);
                    if (!next) setDataModule("");
                    persistAfterStateFlush("dropdown-change");
                  }}
                  options={[{ value: PRODUCT_NONE, label: "None" }, ...productOptions.map((p) => ({ value: p, label: p }))]}
                  placeholder="Select data product"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Data Module</label>
                <FormSelect
                  value={dataModule || MODULE_NONE}
                  onChange={(value) => {
                    markFolderDirty();
                    setDataModule(value === MODULE_NONE ? "" : (value || ""));
                    persistAfterStateFlush("dropdown-change");
                  }}
                  options={[{ value: MODULE_NONE, label: "None" }, ...moduleOptions.map((m) => ({ value: m, label: m }))]}
                  placeholder={dataProduct ? "Select data module" : "Select product first"}
                  disabled={!dataProduct}
                />
              </div>
            </div>
          </div>
        ) : (
          <div>
            <label>JSON</label>
            <Textarea
              rows={20}
              className="code"
              value={jsonText}
              onChange={(e) => {
                markFolderDirty();
                setJsonText(e.target.value);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
