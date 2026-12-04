import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button, Input, Label } from "@datam8/ui";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { IconBtn } from "../model/components/workspace/common/IconBtn";
import type { Solution } from "./solution-types";

export type SolutionSettingsValues = Pick<Solution, "basePath" | "modelPath" | "pluginsPath" | "diagramPath" | "generatorTargets">;

export function SolutionSettingsFields({
  value,
  onChange,
  disabled,
  collapsiblePaths = false,
}: {
  value: SolutionSettingsValues;
  onChange: (next: SolutionSettingsValues) => void;
  disabled?: boolean;
  collapsiblePaths?: boolean;
}) {
  const id = useId();
  const [pathsExpanded, setPathsExpanded] = useState(false);
  const showPaths = !collapsiblePaths || pathsExpanded;
  const addedTargetIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (addedTargetIndex.current === null) return;
    document.getElementById(`${id}-target-${addedTargetIndex.current}-name`)?.focus();
    addedTargetIndex.current = null;
  }, [id, value.generatorTargets.length]);
  const update = (patch: Partial<SolutionSettingsValues>) => onChange({ ...value, ...patch });
  const updateTarget = (index: number, patch: Partial<Solution["generatorTargets"][number]>) => {
    update({ generatorTargets: value.generatorTargets.map((target, i) => i === index ? { ...target, ...patch } : target) });
  };
  const addTarget = () => {
    const names = new Set(value.generatorTargets.map((target) => target.name));
    let name = "target";
    for (let suffix = 2; names.has(name); suffix++) name = `target-${suffix}`;
    addedTargetIndex.current = value.generatorTargets.length;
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
    update({ generatorTargets });
  };

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-5">
      {collapsiblePaths ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-expanded={pathsExpanded}
          onClick={() => setPathsExpanded((expanded) => !expanded)}
        >
          {pathsExpanded ? <ChevronDown className="mr-2 h-4 w-4" aria-hidden="true" /> : <ChevronRight className="mr-2 h-4 w-4" aria-hidden="true" />}
          {pathsExpanded ? "Hide path settings" : "Show path settings"}
        </Button>
      ) : null}
      {showPaths ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <SettingInput id={`${id}-base-path`} label="Base path" value={value.basePath} onChange={(basePath) => update({ basePath })} />
          <SettingInput id={`${id}-model-path`} label="Model path" value={value.modelPath} onChange={(modelPath) => update({ modelPath })} />
          <SettingInput id={`${id}-plugins-path`} label="Plugins path" value={value.pluginsPath || ""} onChange={(pluginsPath) => update({ pluginsPath })} />
          <SettingInput id={`${id}-diagram-path`} label="Diagram path (optional)" value={value.diagramPath || ""} onChange={(diagramPath) => update({ diagramPath })} />
        </div>
      ) : null}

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
          return (
            <article key={index} className="source-block solution-target-card space-y-3" aria-label={name}>
              <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-[1_1_10rem]">
                  <SettingInput id={`${targetId}-name`} label="Name" value={target.name} onChange={(name) => updateTarget(index, { name })} />
                </div>
                <div className="flex h-9 shrink-0 items-center gap-3">
                  <Label className="flex items-center gap-2">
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
              {showPaths ? (
                <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                  <SettingInput id={`${targetId}-source`} label="Source path" value={target.sourcePath} onChange={(sourcePath) => updateTarget(index, { sourcePath })} />
                  <SettingInput id={`${targetId}-output`} label="Output path" value={target.outputPath} onChange={(outputPath) => updateTarget(index, { outputPath })} />
                </div>
              ) : null}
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
