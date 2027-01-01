#!/usr/bin/env bash
# Builds test/elf-smoke.ts to a native ELF with `scriptc build`, runs it, and
# asserts the ACP roundtrip: initialize, session/new, session/prompt with a
# session/update notification, a reverse-request answered by the client, and
# a cancellation notification. Requires `pnpm install` to have run. Runs as
# part of `pnpm test`.
set -euo pipefail

PKG="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$PKG/../.." && pwd)"
OUT="${TMPDIR:-/tmp}/chttp-acp-elf-smoke"

fail() {
  echo "elf.test FAIL: $*" >&2
  exit 1
}

cd "$ROOT"
# Prefer the workspace-root binary; `pnpm exec` resolves to a stray PATH
# pnpm on some machines.
BIN="scriptc"
if [ -x node_modules/.bin/scriptc ]; then
  BIN="node_modules/.bin/scriptc"
fi
"$BIN" build "$PKG/test/elf-smoke.ts" -o "$OUT" >/dev/null \
  || fail "scriptc build"
echo "build OK"

# Write the agent script to a temp file and pass node + script path to the ELF.
NODE_BIN=$(command -v node)
AGENT_SCRIPT=$(mktemp /tmp/acp-elf-agent.XXXXXX.cjs)
cat >"$AGENT_SCRIPT" <<'EOF'
const { connect } = require("node:net");
const readline = require("node:readline");
const port = Number(process.env.ACP_PORT);
const up = connect(port, "127.0.0.1");
let pending = "";
up.on("data", (chunk) => {
  pending += chunk.toString("utf8");
  for (;;) {
    const nl = pending.indexOf("\n");
    if (nl < 0) return;
    const line = pending.slice(0, nl);
    pending = pending.slice(nl + 1);
    process.stdout.write(line + "\n");
  }
});
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (line.trim().length === 0) return;
  up.write(line + "\n");
});
EOF

res=$(timeout 30 "$OUT" "$NODE_BIN" "$AGENT_SCRIPT" 2>&1)
rm -f "$AGENT_SCRIPT"
printf '%s\n' "$res" | grep -q '^agent: elf-agent$' \
  || fail "initialize: $res"
printf '%s\n' "$res" | grep -q '^loadSession: true$' \
  || fail "loadSession capability: $res"
printf '%s\n' "$res" | grep -q '^session: sess_elf$' \
  || fail "session/new: $res"
printf '%s\n' "$res" | grep -q '^stopReason: end_turn$' \
  || fail "session/prompt: $res"
printf '%s\n' "$res" | grep -q '^update: sess_elf:hello from the elf$' \
  || fail "session/update notification: $res"
printf '%s\n' "$res" | grep -q '^permission: allow-once$' \
  || fail "reverse-request dispatch: $res"
printf '%s\n' "$res" | grep -q '^cancel: sent$' \
  || fail "session/cancel: $res"
printf '%s\n' "$res" | grep -q '^elf-acp-smoke OK$' \
  || fail "smoke end: $res"

echo "elf.test OK"
