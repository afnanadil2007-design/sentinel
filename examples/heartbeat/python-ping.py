#!/usr/bin/env python3
"""Report a successful run to Sentinel using only the standard library.

Environment: SENTINEL_URL, SENTINEL_HB_ID, SENTINEL_HB_TOKEN_FILE (mode 0600). Optional: SENTINEL_RUN_ID.
Call this after your job has verified its own success.
"""
import json
import os
import stat
import sys
import time
import urllib.error
import urllib.request


def main() -> int:
    url, monitor, token_file = (os.environ.get(k) for k in ("SENTINEL_URL", "SENTINEL_HB_ID", "SENTINEL_HB_TOKEN_FILE"))
    if not (url and monitor and token_file):
        print("Set SENTINEL_URL, SENTINEL_HB_ID and SENTINEL_HB_TOKEN_FILE.", file=sys.stderr)
        return 2
    mode = stat.S_IMODE(os.stat(token_file).st_mode)
    if mode & 0o077:
        print(f"Refusing: {token_file} is accessible to others (mode {mode:o}).", file=sys.stderr)
        return 2
    with open(token_file, encoding="utf-8") as handle:
        token = handle.read().strip()
    run_id = os.environ.get("SENTINEL_RUN_ID") or time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    request = urllib.request.Request(
        f"{url}/hb/{monitor}",
        data=json.dumps({"runId": run_id}).encode(),
        method="POST",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            print(response.read().decode())
        return 0
    except urllib.error.HTTPError as error:
        print(f"Sentinel answered HTTP {error.code}.", file=sys.stderr)
    except OSError as error:
        print(f"Could not reach Sentinel: {error}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
