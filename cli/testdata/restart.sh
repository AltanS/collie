set -eu
ROOT='/home/pat/.collie'
LOCKED=""
BUILD=""
for _c in "$ROOT/current/bin/collie" "$ROOT/bin/collie"; do
  if [ -x "$_c" ]; then
    set +e
    HELD=$("$_c" _install-lock take "$$" 'default' 2>/dev/null)
    RC=$?
    set -e
    if [ "$RC" -eq 75 ]; then echo "error: $HELD; nothing was changed" >&2; exit 29; fi
    if [ "$RC" -eq 0 ]; then LOCKED=yes
    elif [ "$RC" -ne 2 ]; then echo "error: ${HELD:-could not take the install lock (exit $RC)}; nothing was changed" >&2; exit 29; fi
    break
  fi
done
collie_lockverb() {
  for _c in "$ROOT/current/bin/collie" "$ROOT/bin/collie"; do
    if [ -x "$_c" ]; then "$_c" _install-lock "$@" >/dev/null 2>&1 || true; return 0; fi
  done
}
collie_beat() {
  [ -n "$LOCKED" ] || return 0
  collie_lockverb beat "$$" "$@"
}
collie_unlock() {
  [ -n "$LOCKED" ] || return 0
  if [ -n "$BUILD" ] && kill -0 "$BUILD" 2>/dev/null; then return 0; fi
  collie_lockverb release "$$"
}
trap 'collie_unlock' EXIT
trap 'exit 143' INT TERM
collie_beat
"$ROOT/bin/collie" restart
