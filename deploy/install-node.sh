#!/usr/bin/env bash
# Install the pinned Node.js release into /opt without touching the system package manager. Dry run unless --apply.
# Checksums below come from https://nodejs.org/dist/v22.23.2/SHASUMS256.txt over HTTPS. Cross-check them against the
# signed SHASUMS256.txt.asc if your threat model needs more than TLS.
set -euo pipefail
VERSION="22.23.2"
X64_SHA="d60acfe00a2932254bb0ad20e01b0d74397a0875595de719654b214f4b03f307"
ARM64_SHA="fff4078c5def658577f92c88db7db3bc0072924bfb93fe52c1e744a54e94abb8"
APPLY=0; [ "${1:-}" = "--apply" ] && APPLY=1
case "$(uname -m)" in x86_64) ARCH=x64; SHA="$X64_SHA";; aarch64) ARCH=arm64; SHA="$ARM64_SHA";; *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1;; esac
FILE="node-v$VERSION-linux-$ARCH.tar.xz"
DEST="/opt/node-v$VERSION"
echo "Plan: download $FILE, verify sha256 $SHA, unpack to $DEST, link /opt/node -> $DEST"
[ "$APPLY" = 1 ] || { echo "Dry run. Re-run with --apply (as root) to do it."; exit 0; }
[ "$(id -u)" = 0 ] || { echo "Run as root." >&2; exit 1; }
tmp="$(mktemp -d)"; trap 'rm -rf -- "$tmp"' EXIT
curl -fsSL -m 300 -o "$tmp/$FILE" "https://nodejs.org/dist/v$VERSION/$FILE"
echo "$SHA  $tmp/$FILE" | sha256sum -c -
if [ ! -d "$DEST" ]; then mkdir -p "$DEST"; tar -xJf "$tmp/$FILE" -C "$DEST" --strip-components=1 --no-same-owner; fi
ln -sfn "$DEST" /opt/node
/opt/node/bin/node --version
