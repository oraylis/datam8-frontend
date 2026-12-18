import type React from "react";
import { useState } from "react";
import { FormSelect, Textarea } from "@datam8/ui";
import { ChevronDown, GripVertical, Trash2 } from "lucide-react";
import type { ModelEntity } from "../../../model-types";
import { IconBtn } from "../common/IconBtn";
import { reindexRecordAfterRemove } from "../hooks/transformationSourceMaps";
import { publishAppError } from "../../../../../shared/ui/appErrorBridge";
import {
  createFunctionSource,
  deleteFunctionSource,
  readFunctionSource,
} from "../../../../../shared/desktop/functionSourceBridge";

const derivePyFilename = (stepName: string): string => {
  const trimmed = (stepName || "").trim();
  const safe = trimmed ? trimmed.replace(/[\\/]/g, "_") : "";
  return `${safe || "function"}.py`;
};

export const derivePySourcePath = (stepName: string, prevSource?: string): string => {
  const filename = derivePyFilename(stepName);
  const prev = prevSource || "";
  const separator = Math.max(prev.lastIndexOf("/"), prev.lastIndexOf("\\"));
  return prev.slice(0, separator + 1) + filename;
};

type EntityTransformationsEditorProps = {
  transformations: any[];
  transformKinds: string[];
  openTransformSources: Record<number, boolean>;
  transformSourceCache: Record<number, string>;
  transformSourceDirty: Record<number, boolean>;
  dragTransformIndex: React.MutableRefObject<number | null>;
  normalizeTransformations: (list: any[]) => any[];
  updateTransformation: (idx: number, updater: (t: any) => any) => void;
  reorderTransformations: (from: number, to: number) => void;
  setTransformations: React.Dispatch<React.SetStateAction<any[]>>;
  setOpenTransformSources: React.Dispatch<React.SetStateAction<Record<number, boolean>>>;
  setTransformSourceCache: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  setTransformSourceDirty: React.Dispatch<React.SetStateAction<Record<number, boolean>>>;
  setSaveError: React.Dispatch<React.SetStateAction<string | null>>;
  markEntityDirty: () => void;
  selectedEntity: ModelEntity | null;
  saveNow: () => Promise<boolean>;
  onCommit?: (reason: "dropdown-change" | "add-item" | "delete-item") => void;
  onDeleteTransformation?: () => void;
};

export const EntityTransformationsEditor = ({
  transformations,
  transformKinds,
  openTransformSources,
  transformSourceCache,
  transformSourceDirty,
  dragTransformIndex,
  normalizeTransformations,
  updateTransformation,
  reorderTransformations,
  setTransformations,
  setOpenTransformSources,
  setTransformSourceCache,
  setTransformSourceDirty,
  setSaveError,
  markEntityDirty,
  selectedEntity,
  saveNow,
  onCommit,
  onDeleteTransformation,
}: EntityTransformationsEditorProps) => {
  const [dragOverState, setDragOverState] = useState<{ index: number; position: "before" | "after" } | null>(null);

  const [functionMutation, setFunctionMutation] = useState(false);

  return (
    <fieldset disabled={functionMutation} className="m-0 min-w-0 border-0 p-0">
        <div className="table entity-transformations-table">
          <div className="table-row table-head" style={{ gridTemplateColumns: "0.4fr 1.6fr 1fr 0.6fr" }}>
            <div></div>
            <div>Name</div>
            <div>Kind</div>
            <div>Actions</div>
          </div>
          {transformations.map((tr, idx) => {
            const mapKey = tr.__uiTransformId ?? `tr-${idx}`;
            const dropClass =
              dragOverState?.index === idx
                ? dragOverState.position === "before"
                  ? "row--drop-before"
                  : "row--drop-after"
                : "";
            const handleDrop = (position: "before" | "after") => {
              const from = dragTransformIndex.current;
              if (from === null) return;
              const baseTarget = position === "before" ? idx : idx + 1;
              const target = from < baseTarget ? baseTarget - 1 : baseTarget;
              reorderTransformations(from, target);
              onCommit?.("add-item");
              dragTransformIndex.current = null;
              setDragOverState(null);
            };
            return (
              <div
                key={mapKey}
                className={`value-row ${openTransformSources[idx] ? "value-row--active" : ""} ${dropClass}`}
                onDragOver={(e) => {
                  if (dragTransformIndex.current === null) return;
                  e.preventDefault();
                  const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
                  const position = e.clientY - rect.top < rect.height / 2 ? "before" : "after";
                  setDragOverState({ index: idx, position });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDrop(dragOverState?.position || "before");
                }}
                onDragLeave={() => {
                  setDragOverState((prev) => (prev?.index === idx ? null : prev));
                }}
              >
                <div className="table-row" style={{ gridTemplateColumns: "0.4fr 1.6fr 1fr 0.6fr" }}>
                  <div>
                    <IconBtn
                      title="Drag to reorder"
                      style={{ cursor: "grab", width: "100%" }}
                      draggable
                      onDragStart={(e) => {
                        dragTransformIndex.current = idx;
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", String(idx));
                      }}
                      onDragEnd={() => {
                        dragTransformIndex.current = null;
                        setDragOverState(null);
                      }}
                    >
                      <GripVertical className="h-4 w-4" />
                    </IconBtn>
                  </div>
                <div>
                  <input
                    data-explicit-autosave={tr.kind === "function" ? "true" : undefined}
                    value={tr.name || ""}
                    aria-label={`Transformation ${idx + 1} name`}
                    onFocus={(e) => {
                      e.currentTarget.dataset.initialName = tr.name || "";
                      e.currentTarget.dataset.initialSource = tr.function?.source || "";
                    }}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      const { initialName, initialSource } = e.currentTarget.dataset;
                      updateTransformation(idx, (t: any) => ({
                        ...t,
                        name: nextName,
                        ...(t.kind === "function" && t.function?.source ? {
                          function: { ...t.function, source: nextName === initialName && initialSource
                            ? initialSource
                            : derivePySourcePath(nextName, t.function.source) },
                        } : {}),
                      }));
                    }}
                    onBlur={() => {
                      if (tr.kind === "function") onCommit?.("dropdown-change");
                    }}
                  />
                </div>
                <div>
                  <FormSelect
                    value={tr.kind || ""}
                    onChange={(kind) => {
                      const source = tr.function?.source || derivePySourcePath(tr.name || "");
                      const createsFunction = kind === "function" && tr.kind !== "function";
                      const commitKind = () => {
                        updateTransformation(idx, (t: any) => ({
                          ...t,
                          kind,
                          function:
                            kind === "function"
                              ? { ...(t.function || {}), source }
                              : undefined,
                          __uiPrevFunctionSource:
                            kind === "function"
                              ? t.__uiPrevFunctionSource || t.function?.source || source
                              : undefined,
                        }));
                        onCommit?.("dropdown-change");
                      };
                      if (createsFunction && selectedEntity?.relPath) {
                        setFunctionMutation(true);
                        void (async () => {
                          if (!(await saveNow())) return;
                          await createFunctionSource({
                            source,
                            modelEntityId: selectedEntity.content?.id,
                            stepNo: tr.stepNo ?? idx + 1,
                            name: tr.name,
                          });
                          setTransformSourceCache((prev) => ({ ...prev, [idx]: "" }));
                          setTransformSourceDirty((prev) => ({ ...prev, [idx]: false }));
                          commitKind();
                        })().catch((err) => {
                          const message = (err as Error).message || "Failed to create function source.";
                          publishAppError("Function creation failed", message);
                        }).finally(() => setFunctionMutation(false));
                        return;
                      }
                      commitKind();
                    }}
                    options={[{ value: "", label: "Select kind" }, ...transformKinds.map((k) => ({ value: k, label: k }))]}
                    placeholder="Select kind"
                  />
                </div>
                <div className="actions actions--tight">
                  {tr.kind === "function" ? (
                    <IconBtn
                      active={!!openTransformSources[idx]}
                      title="Toggle code"
                      onClick={async () => {
                        if (
                          !openTransformSources[idx] &&
                          tr.function?.source &&
                          !Object.prototype.hasOwnProperty.call(transformSourceCache, idx)
                        ) {
                          setFunctionMutation(true);
                          try {
                            const content = await readFunctionSource({
                              modelEntityId: selectedEntity?.content?.id,
                              stepNo: tr.__uiBackendStepNo ?? tr.stepNo ?? idx + 1,
                              name: tr.name,
                            });
                            setTransformSourceCache((prev) => ({ ...prev, [idx]: content || "" }));
                          } catch (err) {
                            console.error("[DataM8] Failed to load function source:", err);
                            setSaveError((err as Error).message || "Failed to load function source.");
                            return;
                          } finally {
                            setFunctionMutation(false);
                          }
                        }
                        setOpenTransformSources((prev) => ({ ...prev, [idx]: !prev[idx] }));
                      }}
                    >
                      <ChevronDown
                        className={`h-4 w-4 chevron-toggle ${openTransformSources[idx] ? "chevron-toggle--open" : ""}`}
                      />
                    </IconBtn>
                  ) : null}
                  <IconBtn
                    title="Remove"
                    onClick={async () => {
                      const removed = transformations[idx];
                      if (removed?.kind === "function") {
                        setFunctionMutation(true);
                        try {
                          if (!(await saveNow())) return;
                          await deleteFunctionSource({
                            modelEntityId: selectedEntity?.content?.id,
                            stepNo: removed.stepNo ?? idx + 1,
                            name: removed.name,
                          });
                        } catch (err) {
                          const message = (err as Error).message || "Failed to delete function transformation.";
                          publishAppError("Function deletion failed", message);
                          return;
                        } finally {
                          setFunctionMutation(false);
                        }
                      }

                      markEntityDirty();
                      setTransformations((list) => normalizeTransformations(list.filter((_, i) => i !== idx)));
                      setOpenTransformSources((prev) => reindexRecordAfterRemove(prev, idx));
                      setTransformSourceCache((prev) => reindexRecordAfterRemove(prev, idx));
                      setTransformSourceDirty((prev) => reindexRecordAfterRemove(prev, idx));
                      onDeleteTransformation?.();
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </IconBtn>
                </div>
              </div>
              {tr.kind === "function" && openTransformSources[idx] ? (
                <div className="source-block">
                  <div className="muted small">Function Source ({tr.function?.source || `${tr.name || "function"}.py`})</div>
                  <Textarea
                    className="code"
                    aria-label={`Transformation ${idx + 1} source code`}
                    rows={10}
                    value={transformSourceCache[idx] ?? ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTransformSourceCache((prev) => ({ ...prev, [idx]: val }));
                      setTransformSourceDirty((prev) => ({ ...prev, [idx]: true }));
                      updateTransformation(idx, (t: any) => ({
                        ...t,
                        function: { ...(t.function || {}), source: t.function?.source || derivePyFilename(t.name || "") },
                      }));
                    }}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
};


