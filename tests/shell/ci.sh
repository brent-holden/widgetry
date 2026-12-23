#!/usr/bin/env bash
# CI wrapper for tests/shell/run.sh: a skip (exit 77, for example when the
# container cannot start a headless GNOME Shell) becomes a visible warning;
# a real failure still fails the job.
set -u
"$(dirname "${BASH_SOURCE[0]}")/run.sh"
status=$?
if [[ "$status" == 77 ]]; then
    echo "::warning::headless GNOME Shell harness skipped"
    exit 0
fi
exit "$status"
