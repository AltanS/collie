set -eu
ROOT='/home/pat/.collie'
LOCKED=""
for _c in "$ROOT/current/bin/collie" "$ROOT/bin/collie"; do
  if [ -x "$_c" ]; then
    set +e
    HELD=$("$_c" _install-lock take "$$" 'default' 2>/dev/null)
    RC=$?
    set -e
    if [ "$RC" -eq 75 ]; then echo "error: $HELD; nothing was changed" >&2; exit 29; fi
    if [ "$RC" -eq 0 ]; then LOCKED=yes; fi
    break
  fi
done
collie_unlock() {
  [ -n "$LOCKED" ] || return 0
  for _c in "$ROOT/current/bin/collie" "$ROOT/bin/collie"; do
    if [ -x "$_c" ]; then "$_c" _install-lock release "$$" >/dev/null 2>&1 || true; return 0; fi
  done
}
trap collie_unlock EXIT INT TERM
"$ROOT/bin/collie" restart
