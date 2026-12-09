"""Build a reproducible, unsigned release archive and file-manifest hash for memos."""
import hashlib
import io
import json
from pathlib import Path
import sys
import zipfile

if len(sys.argv) != 2:
    raise SystemExit("Usage: python3 package-release.py <output-directory>")

root = Path(__file__).resolve().parents[1]
plugin = root / "plugin" / "memos"
manifest = json.loads((plugin / "plugin.json").read_text(encoding="utf-8"))
plugin_id = manifest.get("id")
version = manifest.get("version")
if plugin_id != "memos":
    raise ValueError(f"Expected plugin id 'memos', got: {plugin_id!r}")
if not isinstance(version, str) or not version.strip():
    raise ValueError(f"Expected non-empty plugin version, got: {version!r}")

output = Path(sys.argv[1])
output.mkdir(parents=True, exist_ok=True)

FORBIDDEN_NAMES = {".env", "plugin.sig", ".DS_Store"}


def read_release_file(path: Path) -> bytes:
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Invalid release file: {path.relative_to(plugin).as_posix()}")
    if path.name in FORBIDDEN_NAMES or path.name.startswith(".env."):
        raise ValueError(f"Forbidden file in unsigned release source: {path.relative_to(plugin).as_posix()}")
    return path.read_bytes()


def collect_files() -> list[tuple[str, bytes]]:
    entries: list[tuple[str, bytes]] = []
    for path in sorted(plugin.rglob("*"), key=lambda p: p.relative_to(plugin).as_posix()):
        if path.is_symlink():
            raise ValueError(f"Symlink not allowed in release source: {path.relative_to(plugin).as_posix()}")
        if path.is_dir():
            continue
        rel = path.relative_to(plugin).as_posix()
        entries.append((rel, read_release_file(path)))
    return entries


def build_plugin_zip(entries: list[tuple[str, bytes]]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        for rel, data in entries:
            info = zipfile.ZipInfo(rel, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=zipfile.ZIP_STORED)
    return buf.getvalue()


entries = collect_files()
zip_name = f"memos-{version}.zip"
zip_bytes = build_plugin_zip(entries)
if zip_bytes != build_plugin_zip(entries):
    raise RuntimeError(f"Non-reproducible archive: {zip_name}")

files_manifest = "".join(
    f"{hashlib.sha256(data).hexdigest()}  {rel}\n" for rel, data in entries
)
manifest_sha256 = hashlib.sha256(files_manifest.encode("utf-8")).hexdigest()
zip_sha256 = hashlib.sha256(zip_bytes).hexdigest()

(output / zip_name).write_bytes(zip_bytes)
(output / "FILES.sha256").write_text(files_manifest, encoding="utf-8")
(output / "SHA256SUMS").write_text(
    f"{manifest_sha256}  FILES.sha256\n{zip_sha256}  {zip_name}\n",
    encoding="utf-8",
)

print(
    f"Unsigned release {version}: {len(entries)} files packed into {zip_name}; "
    f"file-manifest sha256={manifest_sha256}; zip sha256={zip_sha256}"
)
