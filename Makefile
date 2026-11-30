.PHONY: check package ci

check:
	glib-compile-schemas --strict --dry-run extension/schemas
	python3 check.py
	python3 tests/check-publish.py

package:
	mkdir -p dist
	gnome-extensions pack --force --extra-source=gamma.js --extra-source="$(CURDIR)/LICENSE" --out-dir="$(CURDIR)/dist" extension
	python3 tests/check-package.py

ci: check package
