"""Check Studio save receipts against WordApp and kill identity and revision mutants."""
import os
from pathlib import Path
import subprocess
import sys

source = Path(sys.argv[1]).resolve()
logs = Path(sys.argv[2]).resolve()
suite = Path(__file__).resolve().parents[1]
lib = source / "crates/ui-egui/src/app/files.rs"
text = lib.read_text()
tests = (source / "crates/ui-egui/src/tests.rs").read_text()
assert (suite / "src/word-save-tests.rs").read_text() in tests
web = (source / "apps/wordcraft-web/src/web.rs").read_text()
assert web.count('app.ui.language = "zh-hant".into();') == 1
assert web.count('for document in self.app.session.documents() { ids.push(&document.id.to_string().into()); }') == 1
logs.mkdir(parents=True, exist_ok=True)
env = dict(os.environ)
env["RUSTC"] = subprocess.check_output(["rustup", "which", "rustc"], text=True).strip()
env["CARGO_HOME"] = "/Volumes/Vibe-Temp/Studio5/cache/cargo"
env["CARGO_TARGET_DIR"] = "/Volumes/Vibe-Temp/Craft/targets/port-wordcraft"
env["CRAFT_FONTS_DIR"] = "/Volumes/Vibe-Temp/Studio5/craft-plugins/fonts"
# NOTE(ceiling): Save tests do not certify release font coverage; check native release fonts separately.
env.pop("CRAFT_FONTS_REQUIRED", None)


def check(label, test_filter):
    log = logs / f"word-{label}.log"
    command = ["cargo", "test", "--manifest-path", str(source / "Cargo.toml"),
               "-p", "wordcraft-ui-egui", "--lib", test_filter, "--locked"]
    with log.open("w") as output:
        result = subprocess.run(command, env=env, stdout=output, stderr=subprocess.STDOUT)
    report = log.read_text()
    for line in report.splitlines():
        if line.startswith("test result:"):
            print(f"{label}: {line}")
    return result.returncode, report


code, _ = check("save-review", "studio_")
if code:
    raise SystemExit(code)
frame = source / "crates/ui-egui/src/app/frame.rs"
# Each mutant must be killed by its own test: upstream receipt ownership, then the Studio guard.
for label, path, old, new, test in [
    ("identity", lib, "if save.document == current {\n                        self.session.path = Some(path);",
     "if true {\n                        self.session.path = Some(path);", "studio_receipt_belongs_to_the_document_that_was_saved"),
    ("guard", frame, "self.has_unsaved_documents() }", "self.session.dirty }", "studio_dirty_report_includes_background_documents"),
]:
    original = path.read_text()
    assert original.count(old) == 1, label
    try:
        path.write_text(original.replace(old, new))
        code, report = check(f"save-{label}-mutant", test)
    finally:
        path.write_text(original)
    if code != 101 or f"{test} ... FAILED" not in report:
        raise RuntimeError(f"The {label} mutant was not killed by the expected assertion")
code, _ = check("save-restored", "studio_")
raise SystemExit(code)
