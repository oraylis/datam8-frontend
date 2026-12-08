"""Opt-in fault seam for the disposable Electron persistence regression."""

import json
import os
import runpy
from pathlib import Path

from datam8.model.model import EntityFileRef

armed = Path(os.environ["DATAM8_METADATA_FAULT_CONTROL"])
marker = Path(os.environ["DATAM8_METADATA_FAULT_MARKER"])
solution = Path(os.environ["DATAM8_METADATA_FAULT_SOLUTION"]).resolve()
journal = solution.with_name(f".{solution.name}.save-journal")
update_file = EntityFileRef.update


def update(self, *, wrappers, deleted=()):
    if not wrappers or not armed.is_file() or not journal.is_file():
        return update_file(self, wrappers=wrappers, deleted=deleted)
    entries = json.loads(journal.read_text(encoding="utf-8"))
    participants = {entry[0] for entry in entries}
    if len(participants) < 2:
        return update_file(self, wrappers=wrappers, deleted=deleted)
    action = armed.read_text(encoding="utf-8").strip()
    if action == "rollback" and marker.is_file():
        armed.unlink()
        raise OSError("Metadata regression: second write rejected")
    before = self.file_path.read_bytes()
    result = update_file(self, wrappers=wrappers, deleted=deleted)
    if self.file_path.read_bytes() != before:
        marker.write_text(json.dumps({"file": str(self.file_path), "files": sorted(participants)}), encoding="utf-8")
        if action == "interrupt":
            armed.unlink()
            os._exit(79)
    return result


if __name__ == "__main__":
    EntityFileRef.update = update
    runpy.run_module("datam8", run_name="__main__")
