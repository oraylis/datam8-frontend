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

| Area | Covered UI operations | Additional verification |
| --- | --- | --- |
| Data Types | Create, update, rename, target mapping add/edit/remove, delete; rename a referenced type | Model attributes keep valid type references |
| Attribute Types | Create, update, rename, change default type, delete; rename a referenced type | Existing attributes retain their IDs and valid references |
| Data Sources and Types | Create, update, rename, local mapping add/edit/remove, delete; rename a referenced type | Uses a local connector configuration; no external credentials required |
| Properties and Values | Create, update, rename, scope add/edit/remove, value attributes add/edit/remove, delete | Rename definitions and values already assigned to model entities |
| Zones | Rename and move a populated model tree in both directions | Entity IDs, folder locators, functions and files follow the move |
| Data Products and Modules | Create, update, rename and delete | Existing folder assignments follow the renamed product and module |
| Model entities | Create, update name/display name/description, clone, move, rename, delete | Duplicate names and persisted IDs are checked |
| Attributes | Create, rename, assign data and attribute types, assign/change properties, reorder, delete | Retains a real Customer, Product, Order and OrderItem model |
| Sources and relationships | Internal/external create, edit mappings and aliases, delete | Checks internal IDs and external connector metadata |
| Transformations and Functions | Add, edit, reorder and delete steps; create, edit and rename Python; shared Function references | Checks Python files, ownership and generated output |
| Folders | Nested create, update, property inheritance/override, rename and recursive delete | Checks folder IDs, references and relocated entities |
| Solution | New Solution wizard, settings, parent-relative Base path, absolute Model path, workspace regression | The wizard-created solution remains the active solution throughout the lifecycle |
| Persistence safety | Multiple edits during an in-flight save; external-file conflict with retained draft; generator save barrier; reload and restart | Conflict keeps the external bytes and editor draft; later load reads the external value |

Import-from-source, connector-backed browsing, advanced connector configuration,
attribute bulk edit, expressions and multi-selection are not exercised by this
local fixture. External connectors needing credentials or real infrastructure
remain outside the Windows gate. The desktop workspace regression continues to
cover workspace switching and native file selection.

## Data integrity and reports

Each measured operation records its entity and operation types, UI interaction
time, persistence acknowledgement, backend request durations, write-request
count, changed-file count and pass/fail result. Solution open, reload, restart
and generation are measured too. Markdown summaries show sample count, minimum,
maximum and median; detailed JSON retains each operation and request. The report
does not publish P95/P99 values from small samples or enforce timing thresholds.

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
