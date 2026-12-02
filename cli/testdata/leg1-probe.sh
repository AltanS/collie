set -u
umask 077
collie_tool() {
  _n=$1
  if _p=$(command -v "$_n" 2>/dev/null); then
    case $_p in
      /*) printf '%s' "$_p"; return 0 ;;
    esac
  fi
  for _c in "${BUN_INSTALL:-$HOME/.bun}/bin/$_n" "$HOME/.bun/bin/$_n" "$HOME/.local/bin/$_n" \
    "/usr/local/bin/$_n" "/opt/homebrew/bin/$_n" "/usr/bin/$_n" "/bin/$_n" "/usr/sbin/$_n" "/sbin/$_n"; do
    if [ -x "$_c" ]; then printf '%s' "$_c"; return 0; fi
  done
  return 1
}
say() { printf 'collie-probe:%s=%s\n' "$1" "$2"; }
GIT=$(collie_tool git) || GIT=""
BUN=$(collie_tool bun) || BUN=""
HERDR=$(collie_tool herdr) || HERDR=""
HC=$(collie_tool hc) || HC=""
TS=$(collie_tool tailscale) || TS=""
CURL=$(collie_tool curl) || CURL=""
TAR=$(collie_tool tar) || TAR=""
SHA=$(collie_tool sha256sum) || SHA=$(collie_tool shasum) || SHA=""
say home "$HOME"
say git "$GIT"
say bun "$BUN"
say herdr "$HERDR"
say curl "$CURL"
say tar "$TAR"
say sha256 "$SHA"
HCVERSION=""; HCCORE=""
if [ -n "$HC" ]; then
  HCVERSION=$("$HC" --version 2>/dev/null | head -n 1 | tr -d '\r') || HCVERSION=""
  _hs=${HC_SESSION:-default}
  if [ -n "${HC_SOCKET:-}" ]; then HCSOCK=$HC_SOCKET
  elif [ -n "${XDG_RUNTIME_DIR:-}" ]; then HCSOCK="$XDG_RUNTIME_DIR/herdr-core/$_hs.sock"
  elif [ -d "/run/user/$(id -u 2>/dev/null)" ]; then HCSOCK="/run/user/$(id -u)/herdr-core/$_hs.sock"
  else HCSOCK="${XDG_STATE_HOME:-$HOME/.local/state}/herdr-core/$_hs/$_hs.sock"; fi
  if [ -e "$HCSOCK" ]; then HCCORE=live; else HCCORE=down; fi
fi
say hc "$HC"
say hcversion "$HCVERSION"
say hccore "$HCCORE"
CFG=""; CFGSOURCE=""
if [ -n "$HERDR" ]; then
  CFG=$("$HERDR" plugin config-dir 'herdr.collie' 2>/dev/null | head -n 1 | tr -d '\r') || CFG=""
  CFGSOURCE=herdr
elif [ -n "$HC" ]; then
  CFGSOURCE=default
  if [ -n "${HERDR_PLUGIN_CONFIG_DIR:-}" ]; then CFG=$HERDR_PLUGIN_CONFIG_DIR
  elif [ -f "$HOME/.config/herdr/plugins/config/herdr.collie/.env" ]; then CFG="$HOME/.config/herdr/plugins/config/herdr.collie"
  else CFG="$HOME/.config/collie"; fi
fi
say configdir "$CFG"
say configsource "$CFGSOURCE"
ENVHOST=""; ENVPORT=""; ENVMUX=""; ENVINSTANCE=""
if [ -n "$CFG" ] && [ -f "$CFG/.env" ]; then
  ENVHOST=$(sed -n "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}COLLIE_HOST=//p" "$CFG/.env" | tail -n 1 | tr -d "\"'\r")
  ENVPORT=$(sed -n "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}COLLIE_PORT=//p" "$CFG/.env" | tail -n 1 | tr -d "\"'\r")
  ENVMUX=$(sed -n "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}COLLIE_MUX=//p" "$CFG/.env" | tail -n 1 | tr -d "\"'\r")
  ENVINSTANCE=$(sed -n "s/^[[:space:]]*\(export[[:space:]][[:space:]]*\)\{0,1\}COLLIE_INSTANCE=//p" "$CFG/.env" | tail -n 1 | tr -d "\"'\r")
fi
say envhost "$ENVHOST"
say envport "$ENVPORT"
say envmux "$ENVMUX"
say envinstance "$ENVINSTANCE"
CHECKOUT=""
for _d in "$HOME/.collie" "$HOME/collie" "$HOME/.local/share/collie/current" "$HOME"/.config/herdr/plugins/github/*/ "$HOME"/.config/herdr/plugins/local/*/; do
  _d=${_d%/}
  [ -f "$_d/herdr-plugin.toml" ] || continue
  grep -q "herdr\.collie" "$_d/herdr-plugin.toml" 2>/dev/null || continue
  CHECKOUT="$_d"
  break
done
say checkout "$CHECKOUT"
CHECKOUTGIT=""; INSTALLROOT=""
if [ -n "$CHECKOUT" ]; then
  if [ -e "$CHECKOUT/.git" ]; then CHECKOUTGIT=yes; else CHECKOUTGIT=no; fi
  case "$CHECKOUT" in
    */current)
      _r=${CHECKOUT%/current}
      if [ -d "$_r/versions" ]; then INSTALLROOT="$_r"; fi
      ;;
  esac
fi
say checkoutgit "$CHECKOUTGIT"
say installroot "$INSTALLROOT"
COMMIT=""; DIRTY=""; DIRTYFILES=""; BRANCH=""; VERSION=""
if [ -n "$CHECKOUT" ] && [ -n "$GIT" ]; then
  COMMIT=$("$GIT" -C "$CHECKOUT" rev-parse HEAD 2>/dev/null) || COMMIT=""
  BRANCH=$("$GIT" -C "$CHECKOUT" symbolic-ref -q --short HEAD 2>/dev/null) || BRANCH=""
  if [ -n "$COMMIT" ]; then
    DIRTYFILES=$("$GIT" -C "$CHECKOUT" status --porcelain --untracked-files=no 2>/dev/null | head -n 5 | tr "\n" " ")
    if [ -n "$DIRTYFILES" ]; then DIRTY=yes; else DIRTY=no; fi
  fi
fi
if [ -n "$CHECKOUT" ] && [ -x "$CHECKOUT/bin/collie" ]; then
  VERSION=$("$CHECKOUT/bin/collie" version 2>/dev/null | head -n 1) || VERSION=""
fi
say commit "$COMMIT"
say branch "$BRANCH"
say dirty "$DIRTY"
say dirtyfiles "$DIRTYFILES"
say version "$VERSION"
ADDR=""
if [ -n "$TS" ]; then ADDR=$("$TS" ip -4 2>/dev/null | head -n 1) || ADDR=""; fi
say address "$ADDR"
PORTSTATE=unknown
SS=$(collie_tool ss) || SS=""
NETSTAT=$(collie_tool netstat) || NETSTAT=""
LISTEN=""
if [ -n "$SS" ]; then LISTEN=$("$SS" -ltn 2>/dev/null) || LISTEN=""
elif [ -n "$NETSTAT" ]; then LISTEN=$("$NETSTAT" -ltn 2>/dev/null) || LISTEN=""; fi
if [ -n "$LISTEN" ]; then
  if printf '%s\n' "$LISTEN" | grep -q "[:.]8787[[:space:]]"; then PORTSTATE=busy; else PORTSTATE=free; fi
fi
say port "$PORTSTATE"
say probe ok
