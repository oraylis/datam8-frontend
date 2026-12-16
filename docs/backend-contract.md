# Backend Integration (Frontend Consumer View)

The [Generator contract](../submodules/datam8-generator/docs/backend-contract.md)
is authoritative. This page covers frontend consumption and limitations, without
duplicating payload specifications. Use the Generator revision pinned by this
frontend checkout; matching version numbers alone do not establish compatibility.

## Runtime and flows

- Electron starts `python -m datam8 serve` on loopback with a token, parses readiness
  and exposes connection details through preload.
- Desktop solution changes reuse the running backend through the canonical
  [workspace switching contract](../submodules/datam8-generator/docs/backend-contract.md#desktop-workspace-switching).
  Save checks run before switching; requests carry their workspace ID.
- Browser loads the startup-bound workspace through `/solution/full`. The dialog
  path is retained for UI state but does not select another server workspace.
- Editor updates use `/entities/*` and `/model/save`; Reload uses `/model/reload`.
  Schema refresh applies multiple changed entities in one atomic
  `/model/patch-batch` request. A rejected batch leaves the selection in preview.
  Only a missing route on older backends falls back to individual saves and
  per-entity retries. A single entity still uses the individual save path.
- Model and folder writes use backend locators. Tabs and the folder tree use
  logical paths independently of the configured Model directory. New Base
  entries use the file location supplied for the selected collection.
- Model and folder creation use backend-assigned IDs from the returned entities.
  Wizard imports create entities sequentially, then save once; internal sources
  refer to existing entities. See the
  canonical [entity invariants](../submodules/datam8-generator/docs/backend-contract.md#entity-and-function-invariants).
- Browser generation uses synchronous `POST /model/generate`. Desktop delegates
  generation to the CLI through preload. There is no Jobs/SSE layer.
- Connector forms/discovery use `/plugins/*`; navigation/import/refresh use `/sources/*`;
  secrets use `/secrets/check` and `/secrets/set`.

See the canonical contract for envelopes, locators, source ownership, metadata
handles, inheritance and function details.

## Source import consumption

Use connection capabilities and supplied navigation handles without plugin-specific
branches. Binding persists plugin mapping suggestions; runtime imports use the
saved Data Source and Data Source Type mappings.

A non-null import description is authoritative, including its data types and
Attribute Types. When the description is null, the frontend translates metadata
through the same configured matching rules and uses `Regular`; it does not perform
backend default Attribute Type selection. An error is not a null description and
must not trigger an alternative import path. See [connector developer notes](connectors_dev.md)
for ownership and verification requirements.

## Compatibility boundaries

The canonical document includes a **historical endpoint parity surface**. Do not treat
`/generate`, `/fs/list`, `/connectors/*`, `/solution/inspect`, `/solution/new-project`,
`/validate` or migration parity routes as available based on historical docs.

- `FileSystemContext` still contains a `/fs/list` consumer; the current solution dialog
  uses a bound-workspace flow instead of that filesystem browser.
- New Project and migration controls are not guaranteed end-to-end flows against
  the pinned backend. Start the tutorial from a complete sample copy.
- Uploading `.dm8s` alone does not supply its referenced Base, Model, Plugins or templates.
- Function reads, creates, updates, moves and deletes use the API. See the
  [autosave order for Function moves](autosave.md#persistence-model).
- There is no separate solution-validation UI; Generate surfaces validation errors.

## Change policy

Assess contract impact. For HTTP behavior changes, update Generator's canonical
contract first, coordinate consumers and add real completion/state tests.
Documentation corrections describing existing behavior do not change the contract.
