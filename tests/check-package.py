#!/usr/bin/python3
"""Validate exactly what will be distributed, including release identity and licensing."""
import json
import os
from pathlib import Path
import zipfile

root = Path(__file__).resolve().parents[1]
metadata = json.loads((root / "extension/metadata.json").read_text())
assert metadata["uuid"] == "screen-privacy@nguyencobap.github.io"
assert metadata["url"] == "https://github.com/nguyencobap/gnome-screen-privacy"
assert metadata["shell-version"] == ["46", "47", "48", "49", "50", "51"]
assert "session-modes" not in metadata, "Use the default user session so locking restores displays"
assert "version" not in metadata, "GNOME assigns the submission version"
if os.environ.get("GITHUB_REF_TYPE") == "tag":
    assert os.environ["GITHUB_REF_NAME"] == f"v{metadata['version-name']}", "Tag must match version-name"

bundle = root / "dist" / f"{metadata['uuid']}.shell-extension.zip"
with zipfile.ZipFile(bundle) as archive:
    files = {name for name in archive.namelist() if not name.endswith("/")}
    assert files == {"extension.js", "gamma.js", "prefs.js", "metadata.json", "stylesheet.css", "LICENSE",
                     "schemas/org.gnome.shell.extensions.screen-privacy.gschema.xml"}, files
    assert json.loads(archive.read("metadata.json")) == metadata
    assert archive.read("LICENSE") == (root / "LICENSE").read_bytes()
    for filename in ("extension.js", "gamma.js", "prefs.js"):
        assert archive.read(filename) == (root / "extension" / filename).read_bytes()
        assert b"SPDX-License-Identifier: GPL-3.0-or-later" in archive.read(filename)
print(f"PASS: publishable {metadata['version-name']} ZIP contains exact source, schema and GPL license")
