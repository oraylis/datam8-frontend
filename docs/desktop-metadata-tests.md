# Desktop metadata lifecycle tests

The Windows suite drives the actual Electron application with Playwright and the
Generator pinned in the submodule. The New Solution wizard creates the Sales
solution used by the rest of the lifecycle. The test preparation step seeds a
small starting model into that solution's configured Base and Model locations;
all feature changes are then made through the visible UI and regular autosave.

The Base path is parent-relative, the Model path is absolute and external to the
solution directory, and the Generator output path is edited through Solution
Settings. The suite also checks the files on disk and reloads or restarts the
application before accepting persistence.

## Run locally

Use Node 24, Python 3.12 and uv, as in the
[Desktop development setup](dev-desktop.md). Initialize both submodules, run
`npm ci`, and prepare the backend with `uv sync --frozen --all-extras` in
`submodules/datam8-generator`. Build Electron and the renderer before running
the scenarios:

```powershell
npm --workspace apps/desktop run build
npm run build:web:electron
node scripts/test-desktop-metadata.mjs
node scripts/test-desktop-metadata.mjs --persistence
node scripts/test-desktop-workspaces.mjs
node --test scripts/metadata-tests/helpers.test.mjs
npm --workspace apps/web run test
```

The default scenario covers one deterministic Sales lifecycle. The optional
`--persistence` scenario exercises a delayed editor save and an external JSON
conflict while preserving the editor draft. Both scenarios use the same four
entities: Customer, Product, Order and OrderItem.

## Coverage

| Area | UI coverage | Verification and scope |
| --- | --- | --- |
| Data Types | Create, edit, rename, flags, configured target mapping edit, delete | Add/remove target mapping is unavailable while every configured target already has its required mapping |
| Attribute Types | Create, edit, rename, default type, unit, length, precision, scale, relation/property flags, delete | Checks referenced model attributes |
| Data Source Types | Create, edit, rename, connector link, source type mapping add/edit/remove, delete | Links the built-in local CSV connector; no credentials or external service required |
| Data Sources | Create, edit, rename, property assignment, delete | Uses local CSV data for the Import Wizard; existing source type rename is checked |
| Properties and Values | Create, edit, rename, configure supported scopes, value attributes add/edit/remove, nested assignments, delete | Checks assignments across entity, folder, property-value, data-source, data-product, data-module and zone scopes |
| Zones and Data Products | Rename and move populated zone both ways; product/module create, edit, rename and delete | Checks folder metadata and model paths after refactors |
| Model entities | Wizard create/import, edit, clone, rename, individual and multi-select move/delete | New Base entities are assigned to UI-created Model entities; relationship endpoints are created in the UI |
| Attributes | Create, rename, data/attribute type, property, detail fields, flags, expression, bulk edit, reorder, delete | Row selectors exclude the header and resolve by attribute name |
| Sources and relationships | Internal/external create, edit, mapping/alias changes, delete | Exercises the local source and linked UI-created entity; checks persisted IDs and mappings |
| Transformations and Functions | Built-in and Python Function steps; add, edit, reorder, rename, move and delete; shared references | Checks Python files, ownership and generated output |
| Folders | Nested create, edit, product/module and property assignment, inheritance/override, rename and recursive delete | Checks folder IDs, references and relocated entities |
| Import Wizard | Load local CSV tables, select, choose folder, rename and import | Reads a fixture CSV through the built-in connector and verifies generated metadata |
| Generator targets and settings | Add, edit, delete targets; edit external output path; parent-relative Base and absolute Model paths | Generator source path matches the fixture's `generate/__modules` and template layout |
| Persistence safety | Multiple edits during a held save, external-file conflict, generator save barrier, reload and cold restart | Failed and diagnostic operations are excluded from normal performance samples |
| JSON editor | N/A in the current UI | Entity and Base editors expose JSON rendering branches but no reachable mode switch; folder JSON mode also has no user-facing toggle |

Connector types that need credentials, a remote database, network access or
external infrastructure are documented as out of scope for this Windows gate.
The built-in CSV connector covers connector-backed browsing using only local
fixture data. The desktop workspace regression continues to cover workspace
switching and native file selection.

## Data integrity and reports

Each measured operation records its entity and operation types, UI interaction
time, persistence acknowledgement, backend request durations, write-request
count, changed-file count and pass/fail result. Solution open, reload, restart
and generation are measured too. Markdown summaries show sample count, minimum,
maximum and median; detailed JSON retains each operation and request. The report
includes an executed-operation coverage matrix with per-operation pass/fail
counts. It does not publish P95/P99 values from small samples or enforce timing
thresholds.

Checkpoints compare file inventories and SHA-256 hashes, model IDs and locators,
base references, Python function files, pending saves and backend errors. The
frontend, Generator and model-schema commits are recorded with the Windows
runner and runtime versions. Each failed operation is retained in the report;
remaining independent phases and workflow suites still run, and the final merge
gate remains failed if any test suite fails.

The [Windows workflow](../.github/workflows/metadata-tests.yml) builds Electron
once, then runs the lifecycle, persistence safety, Desktop workspace, native
Generator and frontend suites. It uploads their reports even when a test fails.
The required review evidence is the green **Windows metadata merge gate** for
the exact frontend and Generator commits. This workflow does not merge PRs or
modify branch protection.
