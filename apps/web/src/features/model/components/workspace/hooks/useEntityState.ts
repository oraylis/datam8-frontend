import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EntitySection, ModelEntity, PropertyOption } from "../../../model-types";
import { mergeInheritedProps } from "../../../model-utils";
import { normalizeMappingForSave, normalizePropertiesForSave } from "../utils/sourceNormalization";
import { deepEqual } from "../../../../../shared/utils/deepEqual";
import { reindexRecordAfterMove } from "./transformationSourceMaps";
import { renameFunctionSource, saveFunctionSource } from "../../../../../shared/desktop/functionSourceBridge";
import { flushAutosave, resolveQueuedPersistAfterSave } from "./autosaveScheduling";
import { useErrorSurface } from "../../../../../shared/ui/ErrorSurface";
import { compactErrorMessage } from "../../../../../shared/api/errorMessage";

const newTransformId = () => globalThis.crypto?.randomUUID?.() ?? `tr-${Date.now()}-${Math.random()}`;
const cloneDeep = <T,>(value: T): T => JSON.parse(JSON.stringify(value ?? null));
const asNonEmptyString = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const normalizePropertyAssignments = (value: unknown): Array<{ property: string; value: string }> =>
  (Array.isArray(value) ? value : [])
    .map((item: any) => ({
      property: asNonEmptyString(item?.property),
      value: `${item?.value ?? ""}`.trim(),
    }))
    .filter((item) => item.property.length > 0);

export const normalizeOptionalStringField = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value : undefined;

export const isValidInternalSourceLocation = (value: unknown): boolean => {
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value);
  return false;
};

export const serializeEntityContent = ({
  baseContent,
  formValues,
  attributes,
  sources,
  relationships,
  transformations,
  properties,
}: {
  baseContent: any;
  formValues: { name?: string; displayName?: string; description?: string };
  attributes: any[];
  sources: any[];
  relationships: any[];
  transformations: any[];
  properties: any[];
}) => {
  const serializedRelationships = (relationships || []).map((rel: any) => {
    const attributes = (rel.mappings || rel.attributes || []).map((m: any) => ({
      sourceName: m.source ?? m.sourceName,
      targetName: m.target ?? m.targetName,
    }));
    const targetLocation = rel.dataSource
      ? rel.targetLocation
      : rel.targetModelEntityId ?? rel.targetLocation ?? null;
    const out: any = { targetLocation, attributes };
    if (rel.dataSource) out.dataSource = rel.dataSource;
    if (rel.alias) out.alias = rel.alias;
    return out;
  });
  const serializedTransforms = (transformations || []).map((t, i) => {
    const base = { ...t, stepNo: i + 1 };
    delete (base as any).__uiPrevFunctionSource;
    delete (base as any).__uiTransformId;
    delete (base as any).__uiBackendStepNo;
    if (base.kind === "function") {
      base.function = { source: base.function?.source || `${base.name || "function"}.py` };
    } else {
      delete base.function;
    }
    return base;
  });
  const next: any = {
    ...baseContent,
    attributes,
    sources,
    relationships: serializedRelationships,
    transformations: serializedTransforms,
    properties,
  };
  // effectiveProperties is read-only projection from /solution/full and must never be persisted.
  delete next.effectiveProperties;
  const name = formValues.name ?? baseContent?.name;
  const displayName = formValues.displayName ?? baseContent?.displayName;
  const description = formValues.description ?? baseContent?.description;
  if (name !== undefined) next.name = name;
  if (displayName !== undefined) next.displayName = displayName;
  if (description !== undefined) next.description = description;
  else delete next.description;
  return next;
};

export const normalizeRelationshipsForSave = (relationships: any[] | undefined) =>
  (relationships || [])
    .map((rel: any) => {
      const dataSource = asNonEmptyString(rel?.dataSource);
      const targetLocation = dataSource
        ? asNonEmptyString(rel?.targetLocation)
        : rel?.targetModelEntityId ?? rel?.targetLocation ?? null;
      const targetModelEntityId = rel?.targetModelEntityId ?? rel?.targetLocation ?? null;
      const mappings = (rel?.mappings || rel?.attributes || [])
        .map((m: any) => ({
          source: asNonEmptyString(m?.source ?? m?.sourceName),
          target: asNonEmptyString(m?.target ?? m?.targetName),
        }))
        .filter((m: any) => m.source && m.target);
      if (!mappings.length) return null;
      if (dataSource) {
        if (!targetLocation) return null;
        const out: any = {
          dataSource,
          targetLocation,
          mappings,
        };
        const alias = asNonEmptyString(rel?.alias);
        if (alias) out.alias = alias;
        if (rel?.__uiExternalMeta) out.__uiExternalMeta = rel.__uiExternalMeta;
        return out;
      }
      if (targetModelEntityId === null || targetModelEntityId === undefined) return null;
      return {
        ...rel,
        targetModelEntityId,
        mappings,
      };
    })
    .filter((rel: any) => rel !== null);

export const normalizeSourcesForSave = (list: any[] | undefined) =>
  (list || [])
    .map((src) => {
      const isExternal = Object.prototype.hasOwnProperty.call(src ?? {}, "dataSource") || src?.type === "external";
      const mapping = normalizeMappingForSave(src?.mapping).filter((item: any) => {
        const sourceName = asNonEmptyString(item?.sourceName);
        const targetName = asNonEmptyString(item?.targetName);
        return sourceName.length > 0 && targetName.length > 0;
      });
      const properties = normalizePropertiesForSave(src?.properties);
      if (isExternal) {
        const dataSource = asNonEmptyString(src?.dataSource);
        const sourceLocation = src?.sourceLocation;
        if (!dataSource || !isValidInternalSourceLocation(sourceLocation)) return null;
        const out: any = {};
        out.dataSource = dataSource;
        if (src?.sourceAlias) out.sourceAlias = src.sourceAlias;
        out.sourceLocation = sourceLocation;
        if (asNonEmptyString(src?.metadataLocation)) out.metadataLocation = src.metadataLocation;
        if (properties.length) out.properties = properties;
        if (mapping.length) out.mapping = mapping;
        return out;
      }
      if (!isValidInternalSourceLocation(src?.sourceLocation)) return null;
      const out: any = {};
      out.sourceLocation = src?.sourceLocation;
      if (properties.length) out.properties = properties;
      if (mapping.length) out.mapping = mapping;
      return out;
    })
    .filter((src) => src !== null);

export const resetAttributeSaveMarkers = <T extends { __isNew?: boolean; __modified?: boolean }>(attributes: T[]): T[] =>
  attributes.map((attr) => {
    if (!attr?.__isNew && !attr?.__modified) return attr;
    return {
      ...attr,
      __isNew: false,
      __modified: false,
    };
  });

export type EntityEditorDraft = {
  mode: "form" | "json";
  entitySection: EntitySection;
  formState: { name?: string; displayName?: string; description?: string };
  jsonText: string;
  attributes: Record<string, unknown>[];
  sources: Record<string, unknown>[];
  relationships: Record<string, unknown>[];
  transformations: Record<string, unknown>[];
  properties: Record<string, unknown>[];
  openAttributeDetails: Record<string, boolean>;
  openMappingDetails: Record<string, boolean>;
  collapsedMappings: Record<number, boolean>;
  relationshipZones: Record<number, string>;
  openTransformSources: Record<number, boolean>;
  transformSourceCache: Record<number, string>;
  transformSourceDirty: Record<number, boolean>;
};

type EntityStateParams = {
  selectedEntity: ModelEntity | null;
  modelEntities: ModelEntity[];
  entityInheritedProps?: { folderProps: any[] };
  effectiveDataProduct?: string;
  effectiveDataModule?: string;
  propertyOptions: PropertyOption[];
  dataTypes: string[];
  solutionPath: string;
  attributeTypeOptions: { value: string; label: string }[];
  dataTypeDefinitions: Record<string, { hasCharLen?: boolean; hasPrecision?: boolean; hasScale?: boolean }>;
  dataSourceDetails: Record<string, any>;
  dataSourcesRelPath: string | null;
  onDirtyEntity: (relPath: string, dirty: boolean) => void;
  onSave: (updated: ModelEntity) => Promise<ModelEntity>;
  onJumpToEntity: (relPath: string) => void;
  onJumpToDataSource: (name: string) => void;
  dataSourceOptions: string[];
  onPatchBaseEntity: (relPath: string, updater: (content: any) => any) => void;
  getEntityDraft: (relPath: string) => EntityEditorDraft | null;
  setEntityDraft: (relPath: string, draft: EntityEditorDraft | null) => void;
  onSaveNotification?: (status: "saved" | "bulk-saved" | "failed") => void;
};

type PersistReason =
  | "text-blur"
  | "dropdown-change"
  | "tab-switch"
  | "add-item"
  | "delete-item"
  | "undo-delete";

export const useEntityState = ({
  selectedEntity,
  modelEntities,
  entityInheritedProps,
  effectiveDataProduct,
  effectiveDataModule,
  propertyOptions,
  dataTypes,
  dataSourceOptions,
  attributeTypeOptions,
  dataTypeDefinitions,
  solutionPath,
  dataSourceDetails,
  dataSourcesRelPath,
  onDirtyEntity,
  onSave,
  onJumpToEntity,
  onJumpToDataSource,
  onPatchBaseEntity,
  getEntityDraft,
  setEntityDraft,
  onSaveNotification,
}: EntityStateParams) => {
  const { showError, clearError } = useErrorSurface();
  const originalRef = useRef<any | null>(null);
  const originalRelRef = useRef<string | null>(null);
  const pendingSelfSaveAckRef = useRef<ModelEntity | null>(null);
  const ownRenameRelPathRef = useRef<string | null>(null);
  const baselineReadyRef = useRef<boolean>(false);
  const skipNextDirtyRef = useRef<boolean>(false);
  const hydratingRef = useRef<boolean>(false);
  const hydrationFrameRef = useRef<number | null>(null);
  const [mode, setMode] = useState<"form" | "json">("form");
  const [formState, setFormState] = useState<{ name?: string; displayName?: string; description?: string }>({});
  const [jsonText, setJsonText] = useState("");
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "error" | "success">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [entitySection, setEntitySection] = useState<EntitySection>("overview");
  const [attributes, setAttributes] = useState<any[]>([]);
  const [sources, setSources] = useState<any[]>([]);
  const [relationships, setRelationships] = useState<any[]>([]);
  const [transformations, setTransformations] = useState<any[]>([]);
  const [properties, setProperties] = useState<any[]>([]);
  const [openAttributeDetails, setOpenAttributeDetails] = useState<Record<string, boolean>>({});
  const [openMappingDetails, setOpenMappingDetails] = useState<Record<string, boolean>>({});
  const [collapsedMappings, setCollapsedMappings] = useState<Record<number, boolean>>({});
  const [relationshipZones, setRelationshipZones] = useState<Record<number, string>>({});
  const [openTransformSources, setOpenTransformSources] = useState<Record<number, boolean>>({});
  const dragTransformIndex = useRef<number | null>(null);
  const [transformSourceCache, setTransformSourceCache] = useState<Record<number, string>>({});
  const [transformSourceDirty, setTransformSourceDirty] = useState<Record<number, boolean>>({});
  const entityDirtyRef = useRef(false);
  const persistInFlightRef = useRef<Promise<boolean> | null>(null);
  const persistQueuedRef = useRef(false);
  const pendingPersistReasonRef = useRef<PersistReason | null>(null);
  const pendingPersistRevisionRef = useRef(0);
  const changeRevisionRef = useRef(0);
  const [changeRevision, setChangeRevision] = useState(0);
  const [persistRequestTick, setPersistRequestTick] = useState(0);

  const bumpChangeRevision = useCallback(() => {
    const next = changeRevisionRef.current + 1;
    changeRevisionRef.current = next;
    setChangeRevision(next);
  }, []);

  const markEntityDirty = useCallback(() => {
    entityDirtyRef.current = true;
    bumpChangeRevision();
  }, [bumpChangeRevision]);

  const mergedEntityInheritedProps = useMemo(
    () => {
      const localProperties = normalizePropertyAssignments(properties);
      const effectiveProperties = normalizePropertyAssignments(selectedEntity?.content?.effectiveProperties);
      if (effectiveProperties.length > 0) {
        const localKeys = new Set(localProperties.map((item) => `${item.property}::${item.value}`));
        return effectiveProperties.filter((item) => !localKeys.has(`${item.property}::${item.value}`));
      }
      return mergeInheritedProps(entityInheritedProps?.folderProps || [], [], localProperties);
    },
    [entityInheritedProps, properties, selectedEntity?.content?.effectiveProperties],
  );

  const entityPropertyRows = useMemo(
    () => [
      ...(mergedEntityInheritedProps || []).map((p: any) => ({ item: p, inherited: true })),
      ...normalizePropertyAssignments(properties).map((p: any, idx: number) => ({ item: p, inherited: false, idx })),
    ],
    [mergedEntityInheritedProps, properties],
  );

  const zoneFromRelPath = useCallback((relPath: string | undefined) => {
    if (!relPath) return "";
    const parts = relPath.split("/");
    return parts[1] || "";
  }, []);

  const zones = useMemo(
    () => Array.from(new Set(modelEntities.map((m) => zoneFromRelPath(m.relPath)).filter(Boolean))),
    [modelEntities, zoneFromRelPath],
  );

  const transformKinds = useMemo(() => ["builtin", "function"], []);

  const resolveEntityMetaById = useCallback(
    (id: any) => {
      const found = modelEntities.find((m) => m.content?.id === id);
      if (!found) return null;
      const parts = (found.relPath || "").split("/");
      return {
        name: found.name,
        relPath: found.relPath,
        zone: parts[1],
      };
    },
    [modelEntities],
  );

  const resolveEntityNameById = useCallback(
    (id: any) => {
      const found = modelEntities.find((m) => m.content?.id === id);
      return found ? found.name : id;
    },
    [modelEntities],
  );

  const inferSourceType = useCallback((src: any) => {
    if (src?.type === "external" || src?.type === "internal") return src.type;
    return src && Object.prototype.hasOwnProperty.call(src, "dataSource") ? "external" : "internal";
  }, []);

  const resolveInternalMeta = useCallback(
    (src: any) => {
      if (!src) return null;
      const loc = src.sourceLocation;
      const internalTargetId =
        typeof loc === "number" ? loc : typeof loc === "string" && /^\d+$/.test(loc.trim()) ? Number(loc.trim()) : null;
      const metaById = internalTargetId ? resolveEntityMetaById(internalTargetId) : null;
      if (metaById) return metaById;
      const zone = src.zone;
      const name = src.name;
      if (zone && name) {
        const match = modelEntities.find((m) => {
          const parts = (m.relPath || "").split("/");
          return (
            parts[1] === zone &&
            (m.name === name || m.content?.name === name)
          );
        });
        if (match) {
          const parts = (match.relPath || "").split("/");
          return { name: match.name, relPath: match.relPath, zone: parts[1] };
        }
      }
      return null;
    },
    [modelEntities, resolveEntityMetaById],
  );

  const normalizeTransformations = useCallback(
    (list: any[]) =>
      (list || []).map((t: any, i: number) => {
        const next: any = { ...t, stepNo: i + 1, __uiTransformId: t.__uiTransformId ?? newTransformId() };
        if (next.kind === "function" && next.function?.source && !next.__uiPrevFunctionSource) {
          next.__uiPrevFunctionSource = next.function.source;
        }
        if (next.kind !== "function") {
          delete next.__uiPrevFunctionSource;
        }
        return next;
      }),
    [],
  );

  const scheduleHydrationRelease = useCallback(() => {
    if (typeof window === "undefined") {
      hydratingRef.current = false;
      return;
    }
    if (hydrationFrameRef.current !== null) {
      window.cancelAnimationFrame(hydrationFrameRef.current);
    }
    hydrationFrameRef.current = window.requestAnimationFrame(() => {
      hydratingRef.current = false;
      hydrationFrameRef.current = null;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (typeof window !== "undefined" && hydrationFrameRef.current !== null) {
        window.cancelAnimationFrame(hydrationFrameRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const ownRename = ownRenameRelPathRef.current === selectedEntity?.relPath;
    ownRenameRelPathRef.current = null;
    if (ownRename) return;
    entityDirtyRef.current = false;
    persistQueuedRef.current = false;
    pendingPersistReasonRef.current = null;
    pendingPersistRevisionRef.current = 0;
    changeRevisionRef.current = 0;
    setChangeRevision(0);
  }, [selectedEntity?.relPath]);

  useEffect(() => {
    clearError("autosave:model");
  }, [clearError, selectedEntity?.relPath]);

  const normalizeAttributes = useCallback(
    (list: any[], opts?: { forSave?: boolean }) => {
      const forSave = opts?.forSave ?? false;
      const defaultAttrType = attributeTypeOptions?.[0]?.value || "";
      const defaultDataType = dataTypes?.[0] || "string";
      const now = forSave ? new Date().toISOString() : null;
      return (list || []).map((attr: any, idx: number) => {
        if (!forSave) {
          const out: any = { ...attr };
          delete out.__uiId;
          delete out.__isNew;
          delete out.__modified;
          return out;
        }

        const dataType = attr?.dataType || {};
        const normalizeNumeric = (val: any) => {
          if (val === null || val === undefined || val === "") return undefined;
          const num = Number(val);
          return Number.isFinite(num) ? num : undefined;
        };
        const normalizedDataType: any = {};
        normalizedDataType.type = dataType.type || defaultDataType;
        normalizedDataType.nullable = dataType.nullable !== undefined ? !!dataType.nullable : true;
        const charLen = normalizeNumeric(dataType.charLen);
        const precision = normalizeNumeric(dataType.precision);
        const scale = normalizeNumeric(dataType.scale);
        if (charLen !== undefined) normalizedDataType.charLen = charLen;
        if (precision !== undefined) normalizedDataType.precision = precision;
        if (scale !== undefined) normalizedDataType.scale = scale;

        const out: any = {};
        out.ordinalNumber = idx + 1;
        out.name = attr?.name || "";

        const displayName = normalizeOptionalStringField(attr?.displayName);
        if (displayName) out.displayName = displayName;

        const description = normalizeOptionalStringField(attr?.description);
        if (description) out.description = description;

        out.attributeType = attr?.attributeType ?? defaultAttrType ?? "";
        out.dataType = normalizedDataType;

        const isBusinessKey =
          typeof attr?.isBusinessKey === "boolean"
            ? attr.isBusinessKey
            : typeof attr?.isKey === "boolean"
              ? attr.isKey
              : undefined;
        if (typeof isBusinessKey === "boolean") out.isBusinessKey = isBusinessKey;

        const history = normalizeOptionalStringField(attr?.history);
        if (history) out.history = history;

        const expression = normalizeOptionalStringField(attr?.expression);
        if (expression) out.expression = expression;

        const expressionLanguage = normalizeOptionalStringField(attr?.expressionLanguage);
        if (expressionLanguage) out.expressionLanguage = expressionLanguage;

        const unit = normalizeOptionalStringField(attr?.unit);
        if (unit) out.unit = unit;

        if (Array.isArray(attr?.refactorNames) && attr.refactorNames.length > 0) {
          out.refactorNames = attr.refactorNames;
        }

        if (!attr?.__isNew && attr?.__modified && now) {
          out.dateModified = now;
        } else if (attr?.dateModified) {
          out.dateModified = attr.dateModified;
        }

        if (Object.prototype.hasOwnProperty.call(attr, "dateDeleted") && attr.dateDeleted !== undefined) {
          out.dateDeleted = attr.dateDeleted;
        }

        if (attr?.dateAdded) {
          out.dateAdded = attr.dateAdded;
        } else if (now) {
          out.dateAdded = now;
        }

        if (Array.isArray(attr?.properties) && attr.properties.length > 0) {
          out.properties = attr.properties;
        }

        return out;
      });
    },
    [attributeTypeOptions, dataTypes],
  );

  const updateTransformation = useCallback(
    (idx: number, updater: (t: any) => any) => {
      markEntityDirty();
      setTransformations((prev) => normalizeTransformations(prev.map((t, i) => (i === idx ? updater(t) : t))));
    },
    [markEntityDirty, normalizeTransformations],
  );

  const reorderTransformations = useCallback(
    (from: number, to: number) => {
      if (from === to) return;
      markEntityDirty();
      setOpenTransformSources((prev) => reindexRecordAfterMove(prev, from, to));
      setTransformSourceCache((prev) => reindexRecordAfterMove(prev, from, to));
      setTransformSourceDirty((prev) => reindexRecordAfterMove(prev, from, to));
      setTransformations((prev) => {
        const next = [...prev];
        const [item] = next.splice(from, 1);
        next.splice(to, 0, item);
        return normalizeTransformations(next);
      });
    },
    [markEntityDirty, normalizeTransformations],
  );

  useLayoutEffect(() => {
    if (!selectedEntity) return;
    hydratingRef.current = true;
    const previousRelPath = originalRelRef.current;
    const pendingSave = pendingSelfSaveAckRef.current;
    if (pendingSave?.relPath === previousRelPath && (
      selectedEntity.relPath === previousRelPath ||
      (pendingSave.content?.id != null && selectedEntity.content?.id === pendingSave.content.id &&
        selectedEntity.name === pendingSave.name.trim())
    )) {
      pendingSelfSaveAckRef.current = null;
      if (selectedEntity.relPath !== previousRelPath) {
        ownRenameRelPathRef.current = selectedEntity.relPath;
        originalRelRef.current = selectedEntity.relPath;
        setEntityDraft(previousRelPath, null);
      }
      hydratingRef.current = false;
      return;
    }
    if (previousRelPath && previousRelPath !== selectedEntity.relPath && baselineReadyRef.current) {
      pendingSelfSaveAckRef.current = null;
      const previousDraft: EntityEditorDraft = {
        mode,
        entitySection,
        formState: cloneDeep(formState),
        jsonText,
        attributes: cloneDeep(attributes),
        sources: cloneDeep(sources),
        relationships: cloneDeep(relationships),
        transformations: cloneDeep(transformations),
        properties: cloneDeep(properties),
        openAttributeDetails: cloneDeep(openAttributeDetails),
        openMappingDetails: cloneDeep(openMappingDetails),
        collapsedMappings: cloneDeep(collapsedMappings),
        relationshipZones: cloneDeep(relationshipZones),
        openTransformSources: cloneDeep(openTransformSources),
        transformSourceCache: cloneDeep(transformSourceCache),
        transformSourceDirty: cloneDeep(transformSourceDirty),
      };
      setEntityDraft(previousRelPath, previousDraft);
    }

    const relChanged = selectedEntity.relPath !== originalRelRef.current;
    const { content } = selectedEntity;
    const normalizedAttributes = normalizeAttributes(content?.attributes || [], { forSave: false });
    const withIds = normalizedAttributes.map((a: any) => ({
      ...a,
      __uiId:
        a?.__uiId ||
        (typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `attr-${Date.now()}-${Math.random().toString(16).slice(2)}`),
      __isNew: false,
      __modified: false,
    }));
    const sourceState = cloneDeep(content?.sources || []);
    const normalizedRelationships = (content?.relationships || []).map((rel: any) => {
      const mappings = (rel.mappings || rel.attributes || []).map((m: any) => ({
        source: m.source ?? m.sourceName ?? "",
        target: m.target ?? m.targetName ?? "",
      }));
      if (rel?.dataSource) {
        return {
          dataSource: rel.dataSource,
          targetLocation: rel.targetLocation ?? "",
          alias: rel.alias ?? "",
          mappings,
        };
      }
      return {
        targetModelEntityId: rel.targetModelEntityId ?? rel.targetLocation ?? null,
        alias: rel.alias ?? "",
        mappings,
      };
    });
    const normalizedTransformations = (content?.transformations || []).map((t: any, i: number) => ({
      ...t,
      stepNo: i + 1,
      __uiTransformId: newTransformId(),
      __uiBackendStepNo: t.stepNo ?? i + 1,
      __uiPrevFunctionSource: t?.kind === "function" ? t.function?.source : undefined,
    }));
    const baseForm = {
      name: content?.name,
      displayName: content?.displayName,
      description: content?.description,
    };
    const localProperties = normalizePropertyAssignments(content?.properties || []);
    const canonical = serializeEntityContent({
      baseContent: content,
      formValues: baseForm,
      attributes: normalizedAttributes,
      sources: sourceState,
      relationships: normalizedRelationships,
      transformations: normalizedTransformations,
      properties: localProperties,
    });
    if (previousRelPath === selectedEntity.relPath && baselineReadyRef.current && deepEqual(canonical, originalRef.current)) {
      hydratingRef.current = false;
      return;
    }
    baselineReadyRef.current = false;
    originalRef.current = cloneDeep(canonical);
    originalRelRef.current = selectedEntity.relPath;
    const canonicalJson = JSON.stringify(canonical, null, 2);
    const restored = relChanged ? getEntityDraft(selectedEntity.relPath) : null;
    if (restored) {
      const restoredAttributes = (cloneDeep(restored.attributes || withIds) as any[]).map((a: any) => ({
        ...a,
        __uiId:
          a?.__uiId ||
          (typeof crypto !== "undefined" && crypto.randomUUID
            ? crypto.randomUUID()
            : `attr-${Date.now()}-${Math.random().toString(16).slice(2)}`),
      }));
      skipNextDirtyRef.current = false;
      setMode(restored.mode || "form");
      setEntitySection(restored.entitySection || "overview");
      setFormState(cloneDeep(restored.formState || baseForm));
      setJsonText(typeof restored.jsonText === "string" ? restored.jsonText : canonicalJson);
      setAttributes(restoredAttributes);
      setSources(cloneDeep(restored.sources || sourceState));
      setRelationships(cloneDeep(restored.relationships || normalizedRelationships));
      setTransformations(cloneDeep(restored.transformations || normalizedTransformations));
      setProperties(cloneDeep(normalizePropertyAssignments(restored.properties || content?.properties || [])));
      setOpenAttributeDetails(cloneDeep(restored.openAttributeDetails || {}));
      setOpenMappingDetails(cloneDeep(restored.openMappingDetails || {}));
      setCollapsedMappings(cloneDeep(restored.collapsedMappings || {}));
      setRelationshipZones(cloneDeep(restored.relationshipZones || {}));
      setOpenTransformSources(cloneDeep(restored.openTransformSources || {}));
      setTransformSourceCache(cloneDeep(restored.transformSourceCache || {}));
      setTransformSourceDirty(cloneDeep(restored.transformSourceDirty || {}));
      setSaveStatus("idle");
      setSaveError(null);
      baselineReadyRef.current = true;
      scheduleHydrationRelease();
      return;
    }

    skipNextDirtyRef.current = true;
    baselineReadyRef.current = true;
    if (relChanged) {
      setMode("form");
      setEntitySection("overview");
      setOpenAttributeDetails({});
      setOpenMappingDetails({});
      setCollapsedMappings({});
      setRelationshipZones({});
      setOpenTransformSources({});
      setTransformSourceCache({});
      setTransformSourceDirty({});
    }
    setFormState(baseForm);
    setJsonText(canonicalJson);
    setSaveStatus("idle");
    setSaveError(null);
    setAttributes(withIds);
    setSources(sourceState);
    setRelationships(normalizedRelationships);
    setTransformations(normalizedTransformations);
    setProperties(normalizePropertyAssignments(content?.properties || []));
    scheduleHydrationRelease();
  // This hydration effect intentionally runs when the selected entity changes. It snapshots
  // the previous editor state before replacing local state; adding every editor field would
  // rehydrate while the user edits and break draft retention.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getEntityDraft, normalizeAttributes, scheduleHydrationRelease, selectedEntity, setEntityDraft]);

  useEffect(() => {
    if (!relationships.length) {
      setRelationshipZones({});
      return;
    }
    setRelationshipZones((prev) => {
      const next: Record<number, string> = {};
      relationships.forEach((rel, idx) => {
        if (rel?.dataSource) return;
        const target = modelEntities.find((m) => m.content?.id === rel.targetModelEntityId);
        const zone = target ? zoneFromRelPath(target.relPath) : prev[idx] || "";
        if (zone) next[idx] = zone;
      });
      return next;
    });
  }, [relationships, modelEntities, zoneFromRelPath]);

  const buildDraftContent = useCallback(
    (opts?: { forSave?: boolean }) => {
      const forSave = opts?.forSave ?? false;
      if (!selectedEntity) return null;
      if (mode === "json") {
        try {
          const parsed = JSON.parse(jsonText);
          if (forSave && parsed && typeof parsed === "object") {
            delete (parsed as any).effectiveProperties;
          }
          const normalizedAttributes = normalizeAttributes(parsed?.attributes || [], { forSave });
          const sourcePayload = forSave ? normalizeSourcesForSave(parsed?.sources || []) : parsed?.sources || [];
          const relationshipPayload = forSave
            ? serializeEntityContent({
                baseContent: {},
                formValues: {},
                attributes: [],
                sources: [],
                relationships: normalizeRelationshipsForSave(parsed?.relationships || []),
                transformations: [],
                properties: [],
              }).relationships
            : parsed?.relationships || [];
          return { ...parsed, attributes: normalizedAttributes, sources: sourcePayload, relationships: relationshipPayload };
        } catch {
          return "parse-error";
        }
      }
      const normalizedSources = forSave ? normalizeSourcesForSave(sources) : sources;
      const normalizedRelationships = forSave ? normalizeRelationshipsForSave(relationships) : relationships;
      const normalizedAttributes = normalizeAttributes(attributes, { forSave });
      return serializeEntityContent({
        baseContent: selectedEntity.content,
        formValues: formState,
        attributes: normalizedAttributes,
        sources: normalizedSources,
        relationships: normalizedRelationships,
        transformations,
        properties: normalizePropertyAssignments(properties),
      });
    },
    [
      attributes,
      formState,
      mode,
      normalizeAttributes,
      properties,
      relationships,
      selectedEntity,
      sources,
      transformations,
      jsonText,
    ],
  );

  useEffect(() => {
    if (!selectedEntity || originalRelRef.current !== selectedEntity.relPath || !baselineReadyRef.current) return;
    if (hydratingRef.current) return;
    if (skipNextDirtyRef.current) {
      skipNextDirtyRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      if (!selectedEntity || originalRelRef.current !== selectedEntity.relPath || hydratingRef.current) return;
      const draft = buildDraftContent();
      let isDirty = false;
      if (draft === "parse-error") {
        isDirty = true;
      } else {
        isDirty = !deepEqual(draft, originalRef.current);
      }
      if (!isDirty && Object.values(transformSourceDirty).some(Boolean)) {
        isDirty = true;
      }
      entityDirtyRef.current = isDirty;
      if (!isDirty) {
        persistQueuedRef.current = false;
        pendingPersistReasonRef.current = null;
        pendingPersistRevisionRef.current = 0;
        setSaveStatus("idle");
        setSaveError(null);
        clearError("autosave:model");
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [buildDraftContent, clearError, selectedEntity, transformSourceDirty]);

  useEffect(() => {
    if (!selectedEntity || originalRelRef.current !== selectedEntity.relPath || !baselineReadyRef.current) return;
    if (hydratingRef.current) return;
    const relPath = selectedEntity.relPath;
    const timer = window.setTimeout(() => {
      if (!selectedEntity || originalRelRef.current !== relPath || hydratingRef.current) return;
      const draft: EntityEditorDraft = {
        mode,
        entitySection,
        formState: cloneDeep(formState),
        jsonText,
        attributes: cloneDeep(attributes),
        sources: cloneDeep(sources),
        relationships: cloneDeep(relationships),
        transformations: cloneDeep(transformations),
        properties: cloneDeep(properties),
        openAttributeDetails: cloneDeep(openAttributeDetails),
        openMappingDetails: cloneDeep(openMappingDetails),
        collapsedMappings: cloneDeep(collapsedMappings),
        relationshipZones: cloneDeep(relationshipZones),
        openTransformSources: cloneDeep(openTransformSources),
        transformSourceCache: cloneDeep(transformSourceCache),
        transformSourceDirty: cloneDeep(transformSourceDirty),
      };
      setEntityDraft(relPath, draft);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    attributes,
    collapsedMappings,
    entitySection,
    formState,
    jsonText,
    mode,
    openAttributeDetails,
    openMappingDetails,
    openTransformSources,
    properties,
    relationshipZones,
    relationships,
    selectedEntity,
    setEntityDraft,
    sources,
    transformations,
    transformSourceCache,
    transformSourceDirty,
  ]);

  const stagedFunctionSources = useRef(new Map<string, string>());

  const onSubmit = useCallback(async (): Promise<boolean> => {
    if (!selectedEntity) return false;
    let savedRelPath = selectedEntity.relPath;
    setSaveStatus("saving");
    setSaveError(null);
    try {
      const draft = buildDraftContent({ forSave: true });
      if (!draft || draft === "parse-error") {
        const message = "Please fix JSON before saving.";
        setSaveStatus("error");
        setSaveError(message);
        showError("autosave:model", { title: "Model autosave blocked", description: message });
        entityDirtyRef.current = true;
        onDirtyEntity(selectedEntity.relPath, true);
        return false;
      }
      const newContent = draft;
      const saveRevision = changeRevisionRef.current;
      const functionTransforms = transformations
        .map((t, idx) => ({ t, idx, saved: newContent.transformations?.[idx] }))
        .filter(({ t, saved }) => t.kind === "function" && saved?.kind === "function" && t.name === saved.name);
      const dirtyFunctionItems = functionTransforms
        .filter(({ t, idx, saved }) => transformSourceDirty[idx] && typeof transformSourceCache[idx] === "string" &&
          (mode === "form" || t.function?.source === saved.function?.source))
        .map(({ idx, saved }) => ({ idx, saved, code: transformSourceCache[idx] }));
      if (mode === "json" && Object.values(transformSourceDirty).filter(Boolean).length !== dirtyFunctionItems.length) {
        throw new Error("Save the Function source in Form mode before changing its transformation in JSON.");
      }

      for (const { t, saved } of mode === "form" ? functionTransforms : []) {
        const toSource = saved.function?.source;
        const stagedSource = stagedFunctionSources.current.get(t.__uiTransformId);
        const fromSource = stagedSource ?? t.__uiPrevFunctionSource;
        if (!fromSource || !toSource || fromSource === toSource) continue;
        if (stagedSource) throw new Error("Save or reload the pending Function move before renaming it again.");
        await renameFunctionSource({
          toSource,
          modelEntityId: selectedEntity.content?.id,
          stepNo: t.__uiBackendStepNo,
        });
        stagedFunctionSources.current.set(t.__uiTransformId, toSource);
      }

      const updated = { ...selectedEntity, content: newContent, name: newContent?.name || selectedEntity.name };
      pendingSelfSaveAckRef.current = updated;
      const persisted = await onSave(updated);
      savedRelPath = persisted.relPath;
      originalRef.current = cloneDeep(persisted.content);
      const renamed = savedRelPath !== selectedEntity.relPath;
      const committed = new Map(transformations.map((t, idx) => [t.__uiTransformId, {
        before: t, saved: persisted.content.transformations?.[idx],
      }]));
      for (const id of committed.keys()) stagedFunctionSources.current.delete(id);
      setTransformations((current) => current.map((t) => {
        const entry = committed.get(t.__uiTransformId);
        const saved = entry?.saved;
        const savedFunction = saved?.function as { source?: string } | undefined;
        return saved ? {
          ...t,
          ...(renamed && savedFunction && deepEqual(t.function, entry?.before.function)
            ? { function: savedFunction } : {}),
          __uiBackendStepNo: saved.stepNo,
          __uiPrevFunctionSource: savedFunction?.source,
        } : t;
      }));

      for (const item of dirtyFunctionItems) {
        await saveFunctionSource({
          modelEntityId: selectedEntity.content?.id,
          stepNo: item.saved.stepNo,
          name: item.saved.name,
          content: item.code,
        });
      }
      if (dirtyFunctionItems.length && saveRevision === changeRevisionRef.current) {
        setTransformSourceDirty((prev) => {
          const next = { ...prev };
          dirtyFunctionItems.forEach((item) => {
            next[item.idx] = false;
          });
          return next;
        });
      }
      if (saveRevision === changeRevisionRef.current) {
        skipNextDirtyRef.current = true;
        entityDirtyRef.current = false;
        onDirtyEntity(savedRelPath, false);
      }
      setSaveStatus("success");
      clearError("autosave:model");
      setTimeout(() => setSaveStatus("idle"), 1500);
      console.log(`[DataM8] Entity saved: ${savedRelPath}`);
      onSaveNotification?.("saved");
      return true;
    } catch (err) {
      pendingSelfSaveAckRef.current = null;
      console.error("[DataM8] Entity save failed:", err);
      const message = compactErrorMessage(err instanceof Error ? err.message : err, "Save failed.");
      setSaveStatus("error");
      setSaveError(message);
      showError("autosave:model", { title: "Model save failed", description: message });
      entityDirtyRef.current = true;
      onDirtyEntity(savedRelPath, true);
      return false;
    }
  }, [
    buildDraftContent,
    mode,
    onDirtyEntity,
    onSave,
    onSaveNotification,
    selectedEntity,
    transformSourceCache,
    transformSourceDirty,
    transformations,
    showError,
    clearError,
  ]);

  const persistNow = useCallback(
    async (reason: PersistReason): Promise<boolean> => {
      if (!selectedEntity || !entityDirtyRef.current) return true;
      if (persistInFlightRef.current) {
        persistQueuedRef.current = true;
        return false;
      }
      pendingPersistReasonRef.current = null;
      pendingPersistRevisionRef.current = 0;
      const saving = (async () => {
        const saveStartedRevision = changeRevisionRef.current;
        const ok = await onSubmit();
        persistInFlightRef.current = null;
        const queued = resolveQueuedPersistAfterSave(
          persistQueuedRef.current,
          reason,
          changeRevisionRef.current,
          saveStartedRevision,
        );
        if (queued.shouldReschedule) {
          persistQueuedRef.current = false;
          entityDirtyRef.current = queued.dirty;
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
    [onSubmit, selectedEntity],
  );

  const persistLatestRef = useRef(persistNow);
  persistLatestRef.current = persistNow;
  const saveNow = useCallback(
    () => flushAutosave(persistInFlightRef, () => persistLatestRef.current("tab-switch"), () => pendingPersistReasonRef.current !== null),
    [],
  );

  const persistAfterStateFlush = useCallback(
    (reason: PersistReason) => {
      pendingPersistReasonRef.current = reason;
      pendingPersistRevisionRef.current = changeRevisionRef.current;
      setPersistRequestTick((value) => value + 1);
    },
    [],
  );

  useEffect(() => {
    const reason = pendingPersistReasonRef.current;
    if (!reason) return;
    if (changeRevision < pendingPersistRevisionRef.current) return;
    pendingPersistReasonRef.current = null;
    pendingPersistRevisionRef.current = 0;
    void persistNow(reason);
  }, [changeRevision, persistNow, persistRequestTick]);

  return {
    // state
    selectedEntity,
    mode,
    setMode,
    formState,
    setFormState,
    jsonText,
    setJsonText,
    saveStatus,
    saveError,
    setSaveError,
    entitySection,
    setEntitySection,
    attributes,
    setAttributes,
    sources,
    setSources,
    relationships,
    setRelationships,
    transformations,
    setTransformations,
    properties,
    setProperties,
    openAttributeDetails,
    setOpenAttributeDetails,
    openMappingDetails,
    setOpenMappingDetails,
    collapsedMappings,
    setCollapsedMappings,
    relationshipZones,
    setRelationshipZones,
    openTransformSources,
    setOpenTransformSources,
    dragTransformIndex,
    transformSourceCache,
    setTransformSourceCache,
    transformSourceDirty,
    setTransformSourceDirty,
    // helpers
    markEntityDirty,
    entityPropertyRows,
    entityInheritedProps,
    effectiveDataProduct,
    effectiveDataModule,
    zones,
    zoneFromRelPath,
    modelEntities,
    resolveEntityMetaById,
    resolveEntityNameById,
    transformKinds,
    normalizeTransformations,
    updateTransformation,
    reorderTransformations,
    onSubmit,
    persistNow,
    persistAfterStateFlush,
    saveNow,
    dataTypes,
    attributeTypeOptions,
    dataTypeDefinitions,
    solutionPath,
    propertyOptions,
    dataSourceOptions,
    dataSourceDetails,
    onJumpToEntity,
    onJumpToDataSource,
    onPatchBaseEntity,
    dataSourcesRelPath,
  };
};
