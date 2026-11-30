#!/usr/bin/python3
"""Development checks; Python is not part of the extension's runtime."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

source = Path(__file__).parent
with tempfile.TemporaryDirectory(prefix="screen-privacy-gamma-check-") as runtime:
    subprocess.run(["gjs", "-m", str(source / "tests/check-gamma.js")],
                   env=dict(os.environ, XDG_RUNTIME_DIR=runtime), check=True)
# D-Bus-activated helpers must never share the user's runtime directory.
runtime = tempfile.TemporaryDirectory(prefix="screen-privacy-bus-check-")
try:
    subprocess.run(["dbus-run-session", "--", sys.executable, str(source / "check-shell.py")],
                   env=dict(os.environ, XDG_RUNTIME_DIR=runtime.name), check=True)
finally:
    # Portal FUSE mounts can take a moment to disappear after the bus exits.
    for attempt in range(50):
        try:
            runtime.cleanup()
            break
        except OSError:
            if attempt == 49:
                raise
            time.sleep(.1)
