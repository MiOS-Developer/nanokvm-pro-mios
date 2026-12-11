#!/bin/sh
# MiOS NanoKVM-Pro build installer. Run ON THE KVM as root.
#   sh install.sh check     read-only preflight (changes nothing)
#   sh install.sh install   back up, swap server binary + web, restart nanokvm.service
#   sh install.sh rollback  restore the newest backup, restart nanokvm.service
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
APP=/kvmapp/server
BK_ROOT=/root/mios-nanokvm-backup
mode=${1:-check}
check() {
  echo "== preflight"; uname -m; ldd --version 2>&1 | head -1
  ls -la "$APP" | head -20
  ls -la "$APP/dl_lib" 2>/dev/null || echo "WARN: no $APP/dl_lib"
  [ -d "$APP/web" ] && echo "web dir: $APP/web" || echo "WARN: no $APP/web"
  systemctl is-active nanokvm.service || true
  sha256sum "$APP/NanoKVM-Server" "$HERE/NanoKVM-Server"
  df -h /kvmapp /root | tail -2
}
case "$mode" in
check) check ;;
install)
  check
  ts=$(date -u +%Y%m%dT%H%M%SZ); bk="$BK_ROOT/$ts"; mkdir -p "$bk"
  cp -a "$APP/NanoKVM-Server" "$bk/"; [ -d "$APP/web" ] && cp -a "$APP/web" "$bk/"
  echo "backup: $bk"
  tmp=$(mktemp -d); tar xzf "$HERE/web-dist.tar.gz" -C "$tmp"
  install -m 0755 "$HERE/NanoKVM-Server" "$APP/NanoKVM-Server.new" && mv -f "$APP/NanoKVM-Server.new" "$APP/NanoKVM-Server"
  rm -rf "$APP/web.new" && cp -a "$tmp/dist" "$APP/web.new" && rm -rf "$APP/web" && mv "$APP/web.new" "$APP/web"; rm -rf "$tmp"
  sync; sleep 2; echo "swapped+synced; restarting (a watchdog reset here still boots the new build)"
  systemctl restart nanokvm.service; sleep 8; systemctl is-active nanokvm.service
  curl -sk -o /dev/null -w 'api/vm/hdmi/recovery HTTP %{http_code}\n' https://127.0.0.1/api/vm/hdmi/recovery || true
  ;;
rollback)
  bk=$(ls -1d "$BK_ROOT"/*/ | tail -1); echo "restoring $bk"
  cp -a "$bk/NanoKVM-Server" "$APP/NanoKVM-Server"; [ -d "$bk/web" ] && { rm -rf "$APP/web"; cp -a "$bk/web" "$APP/web"; }; sync
  systemctl restart nanokvm.service; sleep 8; systemctl is-active nanokvm.service ;;
*) echo "usage: $0 check|install|rollback"; exit 2 ;;
esac
