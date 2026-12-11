"""Check Quill upgrades against pinned npm releases of the DSH Web host."""

import argparse
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import traceback

from verify_installed import command, exact_version, verify_upgrade


RUNTIMES = ("0.2.2-rc.5", "0.2.3-alpha.4")
REGISTRY = "https://registry.npmjs.org"


def install_runtime(root, npm, version):
    subprocess.run([
        "node", npm, "install", "--prefix", str(root), "--registry", REGISTRY,
        "--no-audit", "--no-fund", "--save-exact", f"@deepseek-ai/dsh@{version}",
    ], cwd=root, check=True, timeout=300)
    launcher = root / "node_modules" / ".bin" / ("dsh.cmd" if os.name == "nt" else "dsh")
    installed = subprocess.check_output(command(launcher, "--version"), cwd=root, text=True, timeout=20).strip()
    if installed != version:
        raise RuntimeError(f"Expected DSH {version}, got {installed}")
    return launcher


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from", dest="prior", required=True, help="Previous Quill npm version")
    parser.add_argument("--to", dest="target", required=True, help="Expected updated Quill version")
    parser.add_argument("--package", type=Path, help="Optional local Quill archive for the updated version")
    parser.add_argument("--runtime", action="append", help="Exact DSH version to test, repeatable")
    args = parser.parse_args()
    runtimes = tuple(dict.fromkeys(args.runtime or RUNTIMES))
    if not all(map(exact_version, (args.prior, args.target, *runtimes))) or args.prior == args.target:
        parser.error("Use exact npm versions and distinct Quill versions for the upgrade")
    npm = os.environ.get("npm_execpath")
    if not npm:
        parser.error("Run this script through npm run check:compat")
    if args.package is not None and not args.package.is_file():
        parser.error(f"Quill archive not found: {args.package}")
    archive = args.package.resolve() if args.package else None

    failed = []
    for version in runtimes:
        print(f"Checking DSH {version}", flush=True)
        try:
            with tempfile.TemporaryDirectory(prefix="quill-dsh-runtime-", ignore_cleanup_errors=True) as temp:
                launcher = install_runtime(Path(temp).resolve(), npm, version)
                verify_upgrade(launcher, args.prior, args.target, archive, check_module=True)
        except Exception as error:
            # Navigation errors can include the token in the local bootstrap URL.
            message = re.sub(r"https?://127\.0\.0\.1:\d+[^\s\"']*", "[local DSH]", str(error))
            if not message.strip():
                site = traceback.extract_tb(error.__traceback__)[-1]
                message = f"{type(error).__name__} at {Path(site.filename).name}:{site.lineno} ({site.name})"
            print(f"FAIL: DSH {version}: {message}", file=sys.stderr, flush=True)
            failed.append(version)
        else:
            print(f"PASS: DSH {version}", flush=True)
    print(f"Compatibility: {len(runtimes) - len(failed)}/{len(runtimes)} runtimes passed", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
