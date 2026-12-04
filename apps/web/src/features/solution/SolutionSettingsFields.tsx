import { useId, useLayoutEffect, useState } from "react";
import { Badge, Button, Input, Label } from "@datam8/ui";
import { Check, Pencil, Plus, Trash2 } from "lucide-react";
import { IconBtn } from "../model/components/workspace/common/IconBtn";
import type { Solution } from "./solution-types";

export type SolutionSettingsValues = Pick<Solution, "basePath" | "modelPath" | "pluginsPath" | "diagramPath" | "generatorTargets">;

export function SolutionSettingsFields({
  value,
  onChange,
  disabled,
}: {
  value: SolutionSettingsValues;
  onChange: (next: SolutionSettingsValues) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [editingTargetIndex, setEditingTargetIndex] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (editingTargetIndex === null) return;
    document.getElementById(`${id}-target-${editingTargetIndex}-name`)?.focus();
  }, [id, editingTargetIndex]);
  const update = (patch: Partial<SolutionSettingsValues>) => onChange({ ...value, ...patch });
  const updateTarget = (index: number, patch: Partial<Solution["generatorTargets"][number]>) => {
    update({ generatorTargets: value.generatorTargets.map((target, i) => i === index ? { ...target, ...patch } : target) });
  };
  const addTarget = () => {
    const names = new Set(value.generatorTargets.map((target) => target.name));
    let name = "target";
    for (let suffix = 2; names.has(name); suffix++) name = `target-${suffix}`;
    setEditingTargetIndex(value.generatorTargets.length);
    update({
      generatorTargets: [...value.generatorTargets, {
        name,
        isDefault: value.generatorTargets.length === 0,
        sourcePath: "generate",
        outputPath: "output",
      }],
    });
  };
  const removeTarget = (index: number) => {
    const generatorTargets = value.generatorTargets.filter((_, i) => i !== index);
    if (!generatorTargets.length) return;
    if (!generatorTargets.some((item) => item.isDefault)) {
      generatorTargets[0] = { ...generatorTargets[0], isDefault: true };
    }
    if (editingTargetIndex === index) setEditingTargetIndex(null);
    if (editingTargetIndex !== null && editingTargetIndex > index) setEditingTargetIndex(editingTargetIndex - 1);
    update({ generatorTargets });
  };

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <SettingInput id={`${id}-base-path`} label="Base path" value={value.basePath} onChange={(basePath) => update({ basePath })} />
        <SettingInput id={`${id}-model-path`} label="Model path" value={value.modelPath} onChange={(modelPath) => update({ modelPath })} />
        <SettingInput id={`${id}-plugins-path`} label="Plugins path" value={value.pluginsPath || ""} onChange={(pluginsPath) => update({ pluginsPath })} />
        <SettingInput id={`${id}-diagram-path`} label="Diagram path (optional)" value={value.diagramPath || ""} onChange={(diagramPath) => update({ diagramPath })} />
      </div>

      <section className="space-y-3" aria-labelledby={`${id}-targets-title`}>
        <div className="flex items-center justify-between gap-3">
          <h3 id={`${id}-targets-title`} className="text-sm font-semibold">Generator targets</h3>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addTarget}
          >
            <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
            Add target
          </Button>
        </div>
        {value.generatorTargets.map((target, index) => {
          const targetId = `${id}-target-${index}`;
          const name = target.name.trim() || `Target ${index + 1}`;
          const editing = editingTargetIndex === index;
          return (
            <article key={index} className="source-block solution-target-card" aria-labelledby={`${targetId}-title`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <h4 id={`${targetId}-title`} className="section-title source-title">{name}</h4>
                  {target.isDefault ? <Badge variant="secondary">Default</Badge> : null}
                </div>
                <div className="actions actions--tight shrink-0">
                  <IconBtn
                    type="button"
                    title={editing ? "Done editing" : "Edit target"}
                    aria-label={editing ? `Done editing target ${name}` : `Edit target ${name}`}
                    aria-expanded={editing}
                    aria-controls={`${targetId}-details`}
                    onClick={() => setEditingTargetIndex(editing ? null : index)}
                  >
                    {editing ? <Check className="h-4 w-4" aria-hidden="true" /> : <Pencil className="h-4 w-4" aria-hidden="true" />}
                  </IconBtn>
                  <IconBtn
                    type="button"
                    title={value.generatorTargets.length === 1 ? "At least one target is required" : "Remove target"}
                    aria-label={`Remove target ${name}`}
                    disabled={value.generatorTargets.length === 1}
                    onClick={() => removeTarget(index)}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </IconBtn>
                </div>
              </div>
              <div id={`${targetId}-details`} className="mt-2">
                {editing ? (
                  <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                    <SettingInput id={`${targetId}-name`} label="Name" value={target.name} onChange={(name) => updateTarget(index, { name })} />
                    <Label className="flex h-9 items-center gap-2 self-end">
                      <input
                        type="radio"
                        name={`${id}-default-target`}
                        className="accent-primary"
                        checked={!!target.isDefault}
                        onChange={() => update({
                          generatorTargets: value.generatorTargets.map((item, i) => ({ ...item, isDefault: i === index })),
                        })}
                      />
                      Default target
                    </Label>
                    <SettingInput id={`${targetId}-source`} label="Source path" value={target.sourcePath} onChange={(sourcePath) => updateTarget(index, { sourcePath })} />
                    <SettingInput id={`${targetId}-output`} label="Output path" value={target.outputPath} onChange={(outputPath) => updateTarget(index, { outputPath })} />
                  </div>
                ) : (
                  <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">Source path</dt>
                      <dd className="[overflow-wrap:anywhere]">{target.sourcePath || "—"}</dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">Output path</dt>
                      <dd className="[overflow-wrap:anywhere]">{target.outputPath || "—"}</dd>
                    </div>
                  </dl>
                )}
              </div>
            </article>
          );
        })}
      </section>
    </fieldset>
  );
}

function SettingInput({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}
