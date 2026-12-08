# Desktop metadata lifecycle and stress tests

The suite drives the Electron shell and the built web editor with Playwright. It
runs the pinned Generator from the repository submodule. Each run creates a
synthetic solution, a separate Electron profile and an output path outside the
solution, all under the same disposable directory. The lifecycle keeps this
solution through generation, reload and a full Desktop restart. The only stub
is the native file chooser. The HTTP observer records requests without
intercepting them.

## Run locally

Use Node 24, Python 3.12 and uv, as in the
[Desktop development setup](dev-desktop.md). Initialize both submodules, run
`npm ci` and prepare the pinned backend with
`uv sync --frozen --all-extras` from `submodules/datam8-generator`. The npm
entry point builds Electron and the web renderer.

```powershell
npm run test:desktop:metadata
npm run test:desktop:metadata -- --mode stress --profile medium --seed 63829
npm run test:desktop:metadata -- --mode stress --profile small --seed 0 --operations 40 --editing rapid
```

| Profile | Initial model entities | Attributes per initial entity | Default stress operations |
| --- | ---: | ---: | ---: |
| Small | 20 | 15 | 100 |
| Medium | 200 | 30 | 500 |
| Large | 1,000 | 50 | 2,000 |

Lifecycle follows a fixed sequence for all profiles. Stress uses a reproducible
unsigned 32-bit seed. Sequential stress picks among applicable create, update,
rename, clone, move and delete actions. It only moves or deletes entities
created during that run. Rapid stress alternates tabs and edits descriptions
without a separate save or disk check between edits. Mixed stress alternates
blocks of 20 sequential and rapid edits. A rapid block is timed as a unit and
its individual edits are included in the operation log.

## Coverage

| Area | Lifecycle checks | Remaining coverage |
| --- | --- | --- |
| Data Types | Create, update, rename, delete and target mapping CRUD | Rename a type already used by other entities and cover type flags |
| Attribute Types | Create, update, rename, delete, change default data type and refactor referenced attributes | Unit, precision and other optional fields |
| Data Sources | Create, update, rename, delete and local data type mapping CRUD | Connector discovery, schema refresh, connection fields and secrets |
| Data Source Types | Create, update, rename, delete, mapping CRUD and cascade a referenced type rename | Connector selection and connector-provided authentication settings |
| Properties | Create, update, rename, delete and scope CRUD | Refactor or remove a property used across multiple scopes |
| Property Values | Create, update, rename, delete, extra attribute CRUD and refactor a value in use | Change the parent property and edit inherited subproperties |
| Zones | Create, update, rename and delete | Refactor a populated zone and cover its property assignments |
| Data Products and Data Modules | Create, update, rename, delete and refactor names referenced by folder metadata | Properties on products/modules and moving folders whose path encodes product/module names |
| Model entities | Create, edit name/display name/description, clone, move, delete and reject a duplicate in the wizard | Import wizard, multi-selection and connector-assisted modeling |
| Attributes | Create, rename, assign data/attribute types, reorder and delete | Bulk edit, column properties and expressions |
| Sources and relationships | Internal and external create/delete, edit source mapping, external source metadata, relationship mapping and alias | Changing the target of an existing source, advanced mapping fields and connector-backed browsing |
| Transformations and functions | Add, edit, reorder and delete steps, create/edit/rename/delete Python sources, edit a source shared by two steps and remove references | Shared sources across separate entities |
| Folders and inheritance | Create, edit, rename with a child entity, delete, assign folder property, inherit, override and restore inherited value | Additional nested folder chains |
| Workspace | Switch tabs with pending edits, verify autosave, reload, restart, generate to a configured external directory and validate the on-disk model with the pinned CLI | The pinned frontend saves through autosave and the reload barrier. Solution Settings is a placeholder |
| Conflicts and recovery | Reject a duplicate entity at the wizard, retain the original and continue modeling | Failed write, backend disconnect and recovery from interrupted persistence |

Each measured operation checks allowed file changes by comparing file metadata.
At checkpoints the suite checks the persisted entity set, expected names,
descriptions and locators, stable and unique IDs, referenced types and IDs,
pending backend changes and function-file ownership. Selected operations
additionally compare the changed fields or Python contents directly. The
pinned Generator currently writes individual model files without a save
journal. The suite checks for residual journals and temporary save files.

## Results and CI

Run artifacts go in `artifacts/desktop-metadata-results/`. Measurements contain
UI action elapsed time, API request timings and count, save request timings,
the first save's offset from the end of the UI action, verification time and
changed files. The first-save offset can be negative when the request starts
before Playwright returns control. Snapshots and assertions after the action
are recorded separately from API durations. Memory snapshots record Electron
working sets by process and the backend process tree's working set. Reload
and reopen are separate measurements.

The Markdown report aggregates min, max, median, P95 and error rates, with
P99 starting at 100 samples. Trace recording and Playwright input latency
affect the end-to-end UI measurement. The performance results are informational. A failing run records its operation and seed, renderer and
Desktop/backend logs, a screenshot and a redacted Playwright trace where the
renderer is available. Pass `--keep-failed-solution` to include the synthetic
solution. The copied descriptor points generation at a directory inside the
copy so it remains usable after temporary cleanup.

The separate [Windows workflow](../.github/workflows/metadata-tests.yml) has
manual dispatch and publishes the summary and diagnostics. The nightly Medium
Stress job is gated by `DATAM8_METADATA_NIGHTLY=true`. Add the Small Lifecycle
job to required PR validation only after the Windows suite is stable.
