# Desktop metadata lifecycle, stress and persistence safety

The suite drives the Electron shell and built web editor with Playwright and
the Generator pinned in the submodule. Each run uses a synthetic solution,
an isolated Electron profile and an output path inside the temporary workspace.
The test workspace survives consecutive edits, generation, reload and a
complete desktop restart. The native file chooser is automated through the
shared Desktop test launcher. Regular HTTP requests go to the real backend.

## Run locally

Use Node 24, Python 3.12 and uv, as in the
[Desktop development setup](dev-desktop.md). Initialize both submodules, run
`npm ci` and prepare the backend with `uv sync --frozen --all-extras` in
`submodules/datam8-generator`. The npm entry point builds the Electron shell and
renderer.

```powershell
npm run test:desktop:metadata
npm run test:desktop:metadata -- --mode stress --profile medium --seed 63829
npm run test:desktop:metadata -- --mode stress --profile small --seed 0 --operations 100 --editing rapid
npm run test:desktop:metadata -- --mode recovery --keep-failed-solution
node --test scripts/metadata-tests/helpers.test.mjs
```

| Profile | Initial model entities | Attributes per initial entity | Default stress operations |
| --- | ---: | ---: | ---: |
| Small | 20 | 15 | 100 |
| Medium | 200 | 30 | 500 |
| Large | 1,000 | 50 | 2,000 |

Lifecycle follows a fixed sequence for all profiles. Stress uses a reproducible
unsigned 32-bit seed. Sequential stress selects among valid Base, Model,
Attribute, Property, source, relationship, transformation, Function, folder
and reload operations. It edits both the initial model and entities created
during the run. The latter are used for model clone, rename, move and delete
scenarios, keeping unrelated fixture references valid. Mixed stress alternates
blocks of 20 sequential and rapid edits. Rapid editing changes multiple fields,
switches between open editors and checks the persisted values at each batch
boundary. Each edit also appears in the operation log.

The rapid scenario holds a real save request while subsequent input is made in
the same editor, then releases it to the real backend. It exercises attribute
add/edit/reorder, Base-to-Model navigation, Function edits and renames, and the
generation save barrier. The generated payload includes the persisted model's
description so the barrier is checked against what the Generator actually read.

Recovery exercises concurrent CLI and external-file edits, retained drafts,
refactor conflicts, destination collisions and recovery after restarting the
application. For the interrupted transaction, a test-only Python entry point
records the real journal participants and the first completed write, then exits
the backend process while the journal is still present. A second scenario
rejects the next write with an I/O error and checks immediate rollback. Both
check original file bytes, journal cleanup and continued editing. The same
Windows gate also runs the pinned Generator's transaction and Function
regressions for low-level failures.

## Coverage

| Area | Scenarios | Further coverage |
| --- | --- | --- |
| Data Types | CRUD, target mapping CRUD and rename a type used by an existing attribute | Optional length, precision and scale flags |
| Attribute Types | CRUD, default data type change and cascading rename of a type used by the initial model | Unit and optional constraint flags |
| Data Sources | CRUD and local mapping CRUD | Connector discovery, schema refresh, connection fields and secret setup |
| Data Source Types | CRUD, mapping CRUD and rename referenced by a source | Connector-provided authentication and connection configuration |
| Properties and Property Values | CRUD, scope CRUD, extra value attributes and rename of definitions and values assigned to existing entities | Additional Base scopes and moving values between properties |
| Zones | CRUD, rename a used zone and relocate its populated tree in both directions | Properties assigned directly to zones |
| Data Products and Data Modules | CRUD and rename names referenced by folder metadata | Properties on products/modules |
| Model entities | Create, edit name/display name/description, clone, move, delete and collision recovery | Import wizard and multi-selection |
| Attributes | Create, rename, assign data/attribute types, assign and change column properties, reorder and delete | Bulk edit and expressions |
| Sources and relationships | Internal and external create/delete, source mapping CRUD, external source metadata, relationship mapping and alias editing | Connector-backed browsing, advanced mapping fields and retargeting an existing internal source |
| Transformations and Functions | Add, edit, reorder and delete steps; create, edit, rename, move and delete Python; sharing within and across entities | Additional legacy function-path combinations |
| Folders | Nested create, edit, product/module changes, inheritance and overrides, rename and relocation with children, recursive delete and collision handling | The editor moves populated zone trees and renames folder subtrees. It has no separate folder-move command |
| Solution | Real New Solution wizard, settings, internal settings paths, parent-relative and absolute paths, workspace switching, generation, reload and restart | Additional external volume layouts |
| Conflict and recovery | CLI vs Editor, external JSON/Python, reference refactor, entity/folder/Function collisions, multi-file rollback and journal recovery | Low-level Function create/delete/move rollback paths run in the pinned Generator regression job |

Each measured operation restricts the paths that may change. Checkpoints
compare SHA-256 hashes, the file inventory, expected IDs and locators, and
references in the on-disk files and backend model. Operations with targeted
edits check their persisted fields and relevant untouched values. Shared
Function paths may have multiple owners. Checkpoints require no unexpected
pending backend changes and no outstanding save journal after recovery.

## Reports and Windows gate

Run artifacts go in `artifacts/desktop-metadata-results/`. Measurements contain
the frontend, Generator and model-schema commits, OS and runner information,
Node, Python and Electron versions, memory snapshots, and counts of requests,
writes and changed files. User interaction timing, observed input-to-write
delay, API durations, model-save time, persistence acknowledgement and
verification time are distinct values. The persistence acknowledgement
includes standalone Function writes that need no separate model save. Open,
reload and restart have their own operation rows. Windows PowerShell samples
the backend process tree's working set. Timing statistics include min, max,
median, P95 and P99 starting at 100 samples. Controlled delays and expected
failures are outside the performance baselines. The metrics are informational.

Artifacts include a seed and operation log, JSON timings, a Markdown summary,
renderer and Desktop/backend logs, and a redacted Playwright trace. A failed
run captures a screenshot where the renderer is available. Pass
`--keep-failed-solution` to include the synthetic solution. The copied
descriptor points generation at a directory inside the copy.

An operation failure is recorded and does not stop later operations in the
scenario. The runner continues through remaining phases where the desktop
workspace is available, then returns a failing exit code if any assertion or
phase failed. The report lists each failed operation and any recovery attempts;
this keeps the CI gate honest while preserving later test results.

The [Windows workflow](../.github/workflows/metadata-tests.yml) has manual
dispatch, an opt-in Medium nightly run and a PR matrix. Drafts leave execution
pending. Marking the Metadata PR ready starts the matrix. The required review
evidence is the green **Windows metadata merge gate** job for the exact
combined frontend and Generator commits. It requires both lifecycle profiles,
both stress profiles, the rapid scenario, recovery, Desktop workspace
regression, and the selected frontend and Generator regressions. Large and
additional seeds are available manually. The workflow does not merge PRs or
modify repository branch protection.
