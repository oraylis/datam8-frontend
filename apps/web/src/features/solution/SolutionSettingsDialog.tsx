import { useRef, useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@datam8/ui";
import { BackendApiError } from "../../shared/api/backendClient";
import { deepEqual } from "../../shared/utils/deepEqual";
import { SolutionSettingsFields, type SolutionSettingsValues } from "./SolutionSettingsFields";
import type { Solution } from "./solution-types";

export function SolutionSettingsDialog({
  solution,
  onClose,
  onSave,
}: {
  solution: Solution;
  onClose: () => void;
  onSave: (settings: SolutionSettingsValues) => Promise<void>;
}) {
  const [settings, setSettings] = useState<SolutionSettingsValues>(() => toSettings(solution));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const canSave = !saving && !deepEqual(settings, toSettings(solution));

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({ ...settings, diagramPath: settings.diagramPath?.trim() || null });
      onClose();
    } catch (err) {
      if (err instanceof BackendApiError && err.status === 405) {
        setError("The running backend cannot save solution settings. Restart DataM8 with CLI 2.2.0 or later.");
      } else {
        setError((err as Error).message || "Failed to save solution settings.");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent
        className="solution-form-dialog flex max-h-[90vh] w-[calc(100%-2rem)] max-w-3xl flex-col overflow-hidden"
        onEnter={canSave ? () => void save() : undefined}
        onOpenAutoFocus={(event) => {
          previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          event.preventDefault();
          titleRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!previousFocus.current?.isConnected) return;
          event.preventDefault();
          previousFocus.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle ref={titleRef} tabIndex={-1}>Solution settings</DialogTitle>
          <DialogDescription>Configure paths and generator targets for the active solution.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto p-1">
          <SolutionSettingsFields value={settings} onChange={setSettings} disabled={saving} />
        </div>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="button" onClick={() => void save()} disabled={!canSave}>
            {saving ? "Saving…" : "Save settings"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function toSettings(solution: Solution): SolutionSettingsValues {
  return {
    basePath: solution.basePath,
    modelPath: solution.modelPath,
    pluginsPath: solution.pluginsPath || "",
    diagramPath: solution.diagramPath || "",
    generatorTargets: solution.generatorTargets.map((target) => ({ ...target })),
  };
}
