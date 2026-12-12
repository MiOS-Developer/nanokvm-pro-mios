#!/bin/sh
# MiOS NanoKVM-Pro build installer. Run ON THE KVM as root.
#   sh install.sh check     read-only preflight (changes nothing)
#   sh install.sh install   back up, swap server binary + web, restart nanokvm.service
#   sh install.sh rollback  restore the newest backup, restart nanokvm.service
#   sh install.sh hot       back up, swap the server binary in /kvmapp AND the
#                           running /dev/shm copy, then restart ONLY the server
#                           process (nanokvm.sh relaunches it in ~2 s). No
#                           usbdev.sh stop, so no USB gadget teardown, no KVM
#                           watchdog reset, virtual media stays mounted.
#   sh install.sh hot-rollback  the same, restoring the newest backup's binary
#   sh install.sh web       back up, swap ONLY the web UI in /kvmapp AND in the
#                           running /dev/shm copy (the one actually served). No
#                           restart: browsers pick it up on reload.
#   sh install.sh web-rollback  the same, restoring the newest web backup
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
hot|hot-rollback)
  check
  SHM=/dev/shm/kvmapp/server
  [ -x "$SHM/NanoKVM-Server" ] || { echo "no running copy at $SHM"; exit 3; }
  pgrep -f '/scripts/nanokvm.sh' >/dev/null || { echo "nanokvm.sh supervisor not running; refusing"; exit 3; }
  if [ "$mode" = hot ]; then
    src="$HERE/NanoKVM-Server"
    ts=$(date -u +%Y%m%dT%H%M%SZ); bk="$BK_ROOT/$ts"; mkdir -p "$bk"
    cp -a "$APP/NanoKVM-Server" "$bk/"; echo "backup: $bk"
  else
    bk=$(ls -1d "$BK_ROOT"/*/ | tail -1); src="$bk/NanoKVM-Server"; echo "restoring $src"
  fi
  for d in "$APP" "$SHM"; do
    install -m 0755 "$src" "$d/NanoKVM-Server.new" && mv -f "$d/NanoKVM-Server.new" "$d/NanoKVM-Server"
  done
  sync
  sha256sum "$APP/NanoKVM-Server" "$SHM/NanoKVM-Server"
  old=$(pgrep -x NanoKVM-Server || true); echo "server pid(s): ${old:-none}; sending TERM"
  [ -n "$old" ] && kill -TERM $old
  i=0; while [ $i -lt 20 ]; do sleep 1; i=$((i+1)); new=$(pgrep -x NanoKVM-Server || true); [ -n "$new" ] && [ "$new" != "$old" ] && break; done
  echo "server pid now: ${new:-none} after ${i}s"; systemctl is-active nanokvm.service
  ls /sys/class/udc/*/state >/dev/null 2>&1 && cat /sys/class/udc/*/state
  ;;
web|web-rollback)
  SHM=/dev/shm/kvmapp/server
  WBK=/root/mios-web-backup
  if [ "$mode" = web ]; then
    ts=$(date -u +%Y%m%dT%H%M%SZ); bk="$WBK/$ts"; mkdir -p "$bk"
    [ -d "$APP/web" ] && cp -a "$APP/web" "$bk/web"
    [ -d "$SHM/web" ] && cp -a "$SHM/web" "$bk/web-shm"
    echo "backup: $bk"
    src=$(mktemp -d); tar xzf "$HERE/web-dist.tar.gz" -C "$src"; src="$src/dist"
  else
    bk=$(ls -1d "$WBK"/*/ | tail -1); src="$bk/web"; echo "restoring $src"
  fi
  [ -f "$src/index.html" ] || { echo "no index.html in $src"; exit 3; }
  for d in "$APP" "$SHM"; do
    [ -d "$d" ] || continue
    rm -rf "$d/web.new" && cp -a "$src" "$d/web.new" && rm -rf "$d/web" && mv "$d/web.new" "$d/web"
  done
  sync
  for d in "$APP" "$SHM"; do [ -f "$d/web/index.html" ] && echo "$d/web: $(grep -o 'assets/index-[^"]*\.js' "$d/web/index.html" | head -1)"; done
  curl -sk https://127.0.0.1/ | grep -o 'assets/index-[^"]*\.js' | head -1 | sed 's/^/served: /' || true
  ;;
*) echo "usage: $0 check|install|rollback|hot|hot-rollback|web|web-rollback"; exit 2 ;;
esac
