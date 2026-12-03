import { useId, useImperativeHandle, useState, type Ref } from "react";
import { Pencil, ShieldCheck, Trash2 } from "lucide-react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormSelect,
  Input,
  Textarea,
} from "@datam8/ui";
import type {
  NativeDefinition,
  Quality,
} from "../../../generated-schema-types";
import { IconBtn } from "../common/IconBtn";
import { parseQualityJson, qualityErrors, type QualityCheck } from "./quality";
import { QualityJsonEditor } from "./QualityArgumentsEditor";
import {
  argumentEntries,
  argumentEntriesJson,
  type ArgumentEntry,
} from "./qualityArgumentDraft";
import "./quality-editor.css";

type Draft = {
  id: string;
  execution: "enforcement" | "monitoring";
  severity: NonNullable<QualityCheck["severity"]>;
  enabled: boolean;
  onViolation: NonNullable<QualityCheck["onViolation"]> | "default";
  description: string;
  expression: string;
  definition: "sql" | "native";
  dialect: string;
  format: NativeDefinition["format"];
  yaml: string;
  text: string;
  json: string;
  argumentMode: "fields" | "json";
  argumentRows: ArgumentEntry[];
  aggregate: boolean;
  sql: string;
  onEmpty: "evaluate" | "no_data";
};
const violationOptions = [
  { value: "quarantine", label: "Quarantine" },
  { value: "keep", label: "Keep" },
  { value: "drop", label: "Drop" },
  { value: "fail", label: "Fail" },
];
const violationOptionsWithReset = [
  ...violationOptions,
  { value: "default", label: "Use severity default" },
];

export type EntityQualityEditorHandle = {
  addSqlCheck: () => void;
  addNativeCheck: () => void;
};

export function EntityQualityGate({
  quality,
  onChange,
}: {
  quality?: Quality;
  onChange: (value: Quality) => void;
}) {
  const headingId = useId();
  const statusId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(quality?.maxFailureRatePct ?? "");
  const rate = Number(text);
  const valid =
    text === "" || (Number.isFinite(rate) && rate >= 0 && rate <= 100);
  const status = !valid
    ? "Enter a percentage between 0 and 100."
    : text === ""
      ? "No limit set"
      : rate === 0
        ? "Stops on any error"
        : `Stops above ${text}%`;

  return (
    <section className="quality-gate" aria-labelledby={headingId}>
      <div className="quality-gate-copy">
        <h4 id={headingId}>Quality gate</h4>
        <p>
          Stops dependent processing when the share of rows with errors exceeds
          the limit. Valid rows and metrics are written first.
        </p>
      </div>
      <div className="quality-gate-control">
        <label>
          <span className="label-token">
            Maximum failure rate<span className="sr-only"> (%)</span>
          </span>
          <span className="quality-gate-input">
            <Input
              type="number"
              min={0}
              max={100}
              step="any"
              value={text}
              aria-describedby={statusId}
              aria-invalid={!valid}
              data-explicit-autosave="true"
              placeholder="—"
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => {
                if (draft === null) return;
                const next = { ...quality, checks: quality?.checks ?? [] };
                if (text === "") delete next.maxFailureRatePct;
                else next.maxFailureRatePct = rate;
                onChange(next);
                setDraft(null);
              }}
            />
            <span aria-hidden="true">%</span>
          </span>
        </label>
        <p
          id={statusId}
          className={valid ? undefined : "quality-error"}
          aria-live="polite"
        >
          {status}
        </p>
      </div>
    </section>
  );
}

export function EntityQualityEditor({
  ref,
  quality,
  onChange,
  saveError,
}: {
  ref?: Ref<EntityQualityEditorHandle>;
  quality?: Quality;
  onChange: (value: Quality) => void;
  saveError?: string | null;
}) {
  const checks = quality?.checks || [];
  const aggregateId = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const updateDraft = (patch: Partial<Draft>) =>
    setDraft((d) => (d ? { ...d, ...patch } : d));
  const open = (
    index: number | null,
    definition: Draft["definition"] = "sql",
  ) => {
    const check = index === null ? undefined : checks[index];
    setEditing(index);
    let id = check?.id || "quality_check";
    if (index === null) {
      let n = 1;
      while (checks.some((c) => c.id === id)) id = `quality_check_${n++}`;
    }
    const stored = check?.definition;
    const native = stored?.type === "native" ? stored : undefined;
    const jsonValue =
      native?.format === "json" && typeof native.value !== "string"
        ? native.value
        : {};
    setDraft({
      id,
      execution: check?.execution ?? "enforcement",
      severity: check?.severity ?? "error",
      enabled: check?.enabled ?? true,
      onViolation: check?.onViolation ?? "default",
      description: check?.description ?? "",
      expression: stored?.type === "sql" ? stored.expression : "",
      dialect: stored?.type === "sql" ? (stored.dialect ?? "") : "",
      definition: stored?.type ?? definition,
      format: native?.format ?? "json",
      yaml: native?.format === "yaml" ? String(native.value) : "",
      text: native?.format === "text" ? String(native.value) : "",
      json: JSON.stringify(jsonValue, null, 2),
      argumentMode: "fields",
      argumentRows: argumentEntries(jsonValue),
      aggregate: check?.input !== undefined,
      sql: check?.input?.query ?? "",
      onEmpty: check?.input?.onEmpty ?? "evaluate",
    });
  };
  useImperativeHandle(ref, () => ({
    addSqlCheck: () => open(null),
    addNativeCheck: () => open(null, "native"),
  }));
  let parsedJson: ReturnType<typeof parseQualityJson> = {};
  let jsonError: string | null = null;
  let fieldsError = false;
  let jsonText = draft?.json ?? "{}";
  if (draft?.definition === "native" && draft.format === "json") {
    try {
      if (draft.argumentMode === "fields") {
        try {
          jsonText = argumentEntriesJson(draft.argumentRows);
        } catch (error) {
          fieldsError = true;
          throw error;
        }
      }
      parsedJson = parseQualityJson(jsonText);
    } catch (error) {
      jsonError =
        error instanceof Error ? error.message : "Invalid native JSON.";
    }
  }
  const candidate: QualityCheck | null = draft
    ? {
        id: draft.id.trim(),
        execution: draft.execution,
        ...(draft.enabled ? {} : { enabled: false }),
        ...(draft.severity !== "error" ? { severity: draft.severity } : {}),
        ...(draft.execution === "enforcement" && draft.onViolation !== "default"
          ? { onViolation: draft.onViolation }
          : {}),
        ...(draft.description ? { description: draft.description } : {}),
        definition:
          draft.definition === "native"
            ? {
                type: "native",
                format: draft.format,
                value:
                  draft.format === "json" ? parsedJson : draft[draft.format],
              }
            : {
                type: "sql",
                expression: draft.expression,
                ...(draft.dialect.trim() ? { dialect: draft.dialect } : {}),
              },
        ...(draft.execution === "monitoring" && draft.aggregate
          ? {
              input: {
                type: "sql",
                query: draft.sql,
                ...(draft.onEmpty !== "evaluate"
                  ? { onEmpty: draft.onEmpty }
                  : {}),
              },
            }
          : {}),
      }
    : null;
  const nextChecks = candidate
    ? editing === null
      ? [...checks, candidate]
      : checks.map((c, i) => (i === editing ? candidate : c))
    : checks;
  const errors = candidate
    ? qualityErrors({ ...quality, checks: nextChecks })
    : [];
  if (jsonError) errors.unshift(jsonError);
  return (
    <section aria-label="Quality configuration" className="quality-workspace">
      {saveError && <p role="alert">{saveError}</p>}
      {checks.length ? (
        <div className="quality-check-list" aria-label="Quality checks">
          {checks.map((check, index) => (
            <article
              className="source-block quality-check-card"
              key={check.id}
              aria-label={check.id}
            >
              <div className="section-header quality-check-header">
                <div className="source-header-main">
                  <div className="source-eyebrow">
                    <span
                      className={`source-kind ${check.definition.type === "native" ? "source-kind--external" : "source-kind--internal"}`}
                    >
                      {check.definition.type === "native" ? "Native" : "SQL"}
                    </span>
                    <span>
                      {check.execution === "enforcement"
                        ? "Enforcement"
                        : check.input !== undefined
                          ? "Aggregate monitoring"
                          : "Row monitoring"}
                      {" · "}
                      {check.severity === "warning"
                        ? "Warning"
                        : check.severity === "info"
                          ? "Info"
                          : "Error"}
                      {" · "}
                      {check.enabled === false ? "Disabled" : "Enabled"}
                    </span>
                  </div>
                  <h3 className="section-title source-title">{check.id}</h3>
                  {check.description && (
                    <p className="quality-check-description">
                      {check.description}
                    </p>
                  )}
                </div>
                <div className="actions actions--tight">
                  <IconBtn
                    title={`Edit ${check.id}`}
                    aria-label={`Edit ${check.id}`}
                    onClick={() => open(index)}
                  >
                    <Pencil className="h-4 w-4" />
                  </IconBtn>
                  <IconBtn
                    title={`Delete ${check.id}`}
                    aria-label={`Delete ${check.id}`}
                    onClick={() =>
                      onChange({
                        ...quality,
                        checks: checks.filter((_, i) => i !== index),
                      })
                    }
                  >
                    <Trash2 className="h-4 w-4" />
                  </IconBtn>
                </div>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="quality-empty">
          <ShieldCheck size={24} />
          <h4>No quality checks configured</h4>
          <p>
            Add a SQL expression or a native check to check this entity's data.
          </p>
        </div>
      )}
      <Dialog
        open={draft !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setDraft(null);
        }}
      >
        <DialogContent
          data-explicit-autosave="true"
          className="entity-linkage-dialog quality-rule-dialog"
        >
          <DialogHeader className="quality-rule-header">
            <DialogTitle>
              {editing === null ? "Add quality check" : "Edit quality check"}
            </DialogTitle>
            <DialogDescription>
              Define the check and decide how its results are used.
            </DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="quality-rule-scroll">
              <div className="form-grid quality-rule-fields">
                <label className="quality-field">
                  <span className="label-token">Check ID *</span>
                  <Input
                    value={draft.id}
                    onChange={(e) => updateDraft({ id: e.target.value })}
                    placeholder="customer_unique"
                  />
                </label>
                <label className="quality-field">
                  <span className="label-token">Description</span>
                  <Input
                    aria-label="Description"
                    value={draft.description}
                    onChange={(e) =>
                      updateDraft({ description: e.target.value })
                    }
                  />
                </label>
                <label className="quality-field">
                  <span className="label-token">Execution *</span>
                  <FormSelect
                    aria-label="Execution"
                    value={draft.execution}
                    options={[
                      {
                        value: "enforcement",
                        label: "Enforcement",
                        disabled: draft.aggregate,
                      },
                      { value: "monitoring", label: "Monitoring" },
                    ]}
                    onChange={(execution) =>
                      updateDraft({
                        execution: execution as Draft["execution"],
                      })
                    }
                  />
                </label>
                <label className="quality-aggregate-toggle quality-enabled-toggle">
                  <Checkbox
                    aria-label="Enabled"
                    checked={draft.enabled}
                    onCheckedChange={(enabled) =>
                      updateDraft({ enabled: enabled === true })
                    }
                  />
                  Enabled
                </label>
                <p className="full quality-field-help quality-execution-help">
                  {draft.execution === "enforcement"
                    ? "Checks prepared input before writing. Errors count toward the quality gate."
                    : "Checks the written target and records metrics without changing target rows."}
                  {draft.aggregate &&
                    " Disable aggregation before selecting enforcement."}
                </p>
                <label className="quality-field">
                  <span className="label-token">Severity</span>
                  <FormSelect
                    aria-label="Severity"
                    value={draft.severity}
                    options={[
                      { value: "error", label: "Error" },
                      { value: "warning", label: "Warning" },
                      { value: "info", label: "Info" },
                    ]}
                    onChange={(severity) =>
                      updateDraft({ severity: severity as Draft["severity"] })
                    }
                  />
                </label>
                {draft.execution === "enforcement" && (
                  <label className="quality-field">
                    <span className="label-token">On violation</span>
                    <FormSelect
                      aria-label="On violation"
                      value={
                        draft.onViolation === "default" ? "" : draft.onViolation
                      }
                      placeholder={
                        draft.severity === "error" ? "Quarantine" : "Keep"
                      }
                      options={
                        draft.onViolation === "default"
                          ? violationOptions
                          : violationOptionsWithReset
                      }
                      onChange={(onViolation) =>
                        updateDraft({
                          onViolation: onViolation as Draft["onViolation"],
                        })
                      }
                    />
                  </label>
                )}
              </div>
              {draft.execution === "monitoring" && (
                <section
                  className="quality-monitoring"
                  aria-label="Monitoring input"
                >
                  <label
                    className="quality-aggregate-toggle"
                    htmlFor={aggregateId}
                  >
                    <Checkbox
                      id={aggregateId}
                      aria-label="Aggregated check with SQL"
                      checked={draft.aggregate}
                      onCheckedChange={(checked) =>
                        updateDraft({ aggregate: checked === true })
                      }
                    />
                    Aggregate results with a SQL query
                  </label>
                  {draft.aggregate && (
                    <div className="form-grid quality-rule-fields quality-aggregate-fields">
                      <label className="full quality-field">
                        <span className="label-token">SQL query *</span>
                        <Textarea
                          aria-label="SQL query"
                          spellCheck={false}
                          className="quality-sql-editor font-mono"
                          value={draft.sql}
                          placeholder={
                            "SELECT COUNT(*) AS checked_rows,\n       COUNT(Email) * 1.0 / NULLIF(COUNT(*), 0) AS measured_value\nFROM {target}"
                          }
                          onChange={(e) => updateDraft({ sql: e.target.value })}
                        />
                        <span className="quality-field-help">
                          Return one row with <code>checked_rows</code> and{" "}
                          <code>measured_value</code>. Use{" "}
                          <code>{"{target}"}</code> for the current target.
                        </span>
                      </label>
                      <label className="quality-field">
                        <span className="label-token">On empty input</span>
                        <FormSelect
                          aria-label="On empty input"
                          value={draft.onEmpty}
                          options={[
                            {
                              value: "evaluate",
                              label: "Evaluate the condition",
                            },
                            { value: "no_data", label: "Report NO_DATA" },
                          ]}
                          onChange={(onEmpty) =>
                            updateDraft({
                              onEmpty: onEmpty as Draft["onEmpty"],
                            })
                          }
                        />
                        <span className="quality-field-help">
                          Applies when <code>checked_rows = 0</code>. The result
                          contract is always checked.
                        </span>
                      </label>
                    </div>
                  )}
                </section>
              )}
              <div className="form-grid quality-rule-fields">
                <label className="quality-field">
                  <span className="label-token">Definition *</span>
                  <FormSelect
                    aria-label="Definition"
                    value={draft.definition}
                    options={[
                      { value: "sql", label: "SQL expression" },
                      { value: "native", label: "Native" },
                    ]}
                    onChange={(definition) =>
                      updateDraft({
                        definition: definition as Draft["definition"],
                      })
                    }
                  />
                </label>
                {draft.definition === "native" ? (
                  <label className="quality-field">
                    <span className="label-token">Format *</span>
                    <FormSelect
                      aria-label="Native format"
                      value={draft.format}
                      options={[
                        { value: "json", label: "JSON" },
                        { value: "yaml", label: "YAML" },
                        { value: "text", label: "Text" },
                      ]}
                      onChange={(format) =>
                        updateDraft({
                          format: format as NativeDefinition["format"],
                        })
                      }
                    />
                  </label>
                ) : (
                  <label className="quality-field">
                    <span className="label-token">SQL dialect</span>
                    <Input
                      aria-label="SQL dialect"
                      value={draft.dialect}
                      onChange={(event) =>
                        updateDraft({ dialect: event.target.value })
                      }
                    />
                  </label>
                )}
              </div>
              {draft.definition === "sql" ? (
                <label className="quality-field">
                  <span className="label-token">SQL expression *</span>
                  <Textarea
                    aria-label="SQL expression"
                    spellCheck={false}
                    className="quality-sql-editor font-mono"
                    value={draft.expression}
                    placeholder={
                      draft.aggregate
                        ? "COALESCE(measured_value >= 0.95, FALSE)"
                        : "CustomerId IS NOT NULL"
                    }
                    onChange={(e) =>
                      updateDraft({ expression: e.target.value })
                    }
                  />
                  <span className="quality-field-help">
                    Define NULL handling explicitly, for example{" "}
                    <code>COALESCE(Amount &gt;= 0, FALSE)</code>.
                  </span>
                </label>
              ) : draft.format === "json" ? (
                <QualityJsonEditor
                  entries={draft.argumentRows}
                  onEntriesChange={(argumentRows) =>
                    updateDraft({ argumentRows })
                  }
                  json={draft.json}
                  onJsonChange={(json) => updateDraft({ json })}
                  mode={draft.argumentMode}
                  canSwitch={
                    draft.argumentMode === "fields" ? !fieldsError : !jsonError
                  }
                  onModeChange={(mode) => {
                    if (mode === "json")
                      updateDraft({
                        argumentMode: mode,
                        json: jsonError
                          ? jsonText
                          : JSON.stringify(parsedJson, null, 2),
                      });
                    else if (!jsonError)
                      updateDraft({
                        argumentMode: mode,
                        argumentRows: argumentEntries(parsedJson),
                      });
                  }}
                />
              ) : (
                <label className="quality-field">
                  <span className="label-token">
                    {draft.format === "yaml" ? "Native YAML" : "Native text"}
                  </span>
                  <Textarea
                    aria-label={
                      draft.format === "yaml" ? "Native YAML" : "Native text"
                    }
                    spellCheck={false}
                    className="quality-json-editor font-mono"
                    value={draft[draft.format]}
                    onChange={(event) =>
                      updateDraft(
                        draft.format === "yaml"
                          ? { yaml: event.target.value }
                          : { text: event.target.value },
                      )
                    }
                  />
                </label>
              )}
            </div>
          )}
          <DialogFooter className="quality-rule-footer">
            <div className="quality-save-status" aria-live="polite">
              {errors.length ? (
                <div role="alert" className="quality-error">
                  {errors[0]}
                  {errors.length > 1 && <span> ({errors.length} issues)</span>}
                </div>
              ) : (
                <span>Changes apply when you save this check.</span>
              )}
            </div>
            <Button variant="outline" onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button
              disabled={!candidate || errors.length > 0}
              onClick={() => {
                if (candidate && !errors.length) {
                  onChange({ ...quality, checks: nextChecks });
                  setDraft(null);
                }
              }}
            >
              Save check
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
