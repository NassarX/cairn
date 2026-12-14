set -eu

fail() {
  echo "cairn sync: $1" >&2
  exit 1
}

[ -n "${CAIRN_KNOWLEDGE_REPO:-}" ] || fail "CAIRN_KNOWLEDGE_REPO is not set"
[ -n "${CAIRN_MCP_TOKEN:-}" ] || fail "CAIRN_MCP_TOKEN is not set"
export GIT_TERMINAL_PROMPT=0

case $CAIRN_KNOWLEDGE_REPO in
  http://* | https://*)
    host=${CAIRN_KNOWLEDGE_REPO#*://}
    origin=${CAIRN_KNOWLEDGE_REPO%%://*}://${host%%/*}
    ;;
  *) origin=https://none.invalid ;;
esac

foreground_git() {
  git -c maintenance.autoDetach=false -c gc.autoDetach=false "$@"
}

remote_git() {
  foreground_git \
    -c http.followRedirects=false \
    -c http.lowSpeedLimit=1 \
    -c http.lowSpeedTime=300 \
    -c credential.helper= \
    -c "credential.$origin.helper="'!f() { if [ "$1" = get ] && [ -n "${CAIRN_GIT_TOKEN:-}" ]; then echo username=x-access-token; printf "password=%s\n" "$CAIRN_GIT_TOKEN"; fi; }; f' \
    "$@"
}

clone=${TMPDIR:-/tmp}/cairn-knowledge
rm -rf -- "$clone"
remote_git clone -q --depth 1 -- "$CAIRN_KNOWLEDGE_REPO" "$clone" || fail "clone failed: exit status $?"
cd "$clone"

while sleep 300; do
  if remote_git fetch -q --depth 1 origin HEAD; then
    foreground_git reset -q --hard FETCH_HEAD || echo "cairn sync: reset failed: exit status $?" >&2
  else
    echo "cairn sync: fetch failed: exit status $?" >&2
  fi
done &

unset CAIRN_GIT_TOKEN
exec cairn mcp --http "${PORT:-8080}"
