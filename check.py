#!/usr/bin/python3
"""Development checks; Python is not part of the extension's runtime."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

source = Path(__file__).parent
with tempfile.TemporaryDirectory(prefix="screen-privacy-gamma-check-") as runtime:
    subprocess.run(["gjs", "-m", str(source / "tests/check-gamma.js")],
                   env=dict(os.environ, XDG_RUNTIME_DIR=runtime), check=True)
subprocess.run(["dbus-run-session", "--", sys.executable, str(source / "check-shell.py")], check=True)
