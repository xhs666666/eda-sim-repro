#!/bin/bash
set -euo pipefail
export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/opt/node@22/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
cd -P "$(dirname "$0")"
if ! command -v node >/dev/null || ! node -e 'process.exit(+process.versions.node.split(".")[0]>=22?0:1)'; then
  echo '请安装 Node.js 22 或更高版本。'
  exit 1
fi
version=$(node -p 'require("./package.json").version')
export REPRO_STUDIO_PORT="${REPRO_STUDIO_PORT:-4328}"
[[ "$REPRO_STUDIO_PORT" =~ ^[0-9]{4,5}$ ]] || exit 1
base="http://127.0.0.1:$REPRO_STUDIO_PORT/"
url="${base}?case=gpt-A&view=demo"
ready() {
  local page
  page=$(curl --noproxy '*' -fsS --max-time 2 "$base" 2>/dev/null) || return 1
  [[ "$page" == *"v$version<"* && "$page" == *'id="proposal-order"'* ]]
}
launch_demo() {
  echo "录制入口 $url"
  if [[ "${DEMO_NO_OPEN:-0}" != 1 ]]; then open "$url"; fi
}
if ready; then launch_demo; exit 0; fi
if ! node --input-type=module -e 'import "./studio.mjs"' 2>/dev/null; then
  if [[ -d node_modules ]]; then
    echo '请检查当前依赖。未改动现有安装目录。'
    exit 1
  fi
  npm ci --ignore-scripts --no-audit --no-fund
fi
node --input-type=module -e 'import {loadTrial} from "./gpt-archive.mjs";loadTrial()'
node studio.mjs &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
for ((i=0;i<60;i++)); do
  if ! kill -0 "$server" 2>/dev/null; then echo '工作台未能启动，请检查端口。'; exit 1; fi
  if ready; then
    launch_demo
    echo '录屏期间保留这个窗口，按 Ctrl+C 结束。'
    wait "$server"
    exit 0
  fi
  sleep 0.25
done
echo '未能确认录制页版本。'
exit 1
