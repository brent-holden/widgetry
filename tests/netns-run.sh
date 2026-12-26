#!/usr/bin/env bash
# Run a command in the current network namespace with loopback usable.
#
# headless.sh enters a fresh network namespace, where lo starts DOWN and a
# 127.0.0.1 server is unreachable. --keep-caps gives us CAP_NET_ADMIN long
# enough to raise lo; capsh then drops every capability so file-permission
# tests (read-only configs, 0555 directories) still run as the mapped user.
set -euo pipefail

ip link set lo up 2>/dev/null || true
exec capsh --caps='' -- -c 'exec "$0" "$@"' "$@"