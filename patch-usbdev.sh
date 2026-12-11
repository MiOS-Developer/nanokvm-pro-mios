#!/bin/sh
# MiOS: stop the KVM's USB teardown from rebinding the dwc3 controller every time.
# Stock usbdev.sh hid_stop ends with dwc3 unbind+bind unconditionally; with a host
# holding the KVM's USB that rebind is the prime suspect for the hardware-watchdog
# reset seen on every nanokvm.service restart / virtual-media change. After the
# patch the rebind only happens when the gadget directory could not be removed
# (the case the rebind exists for), or when /etc/kvm/mios_force_dwc3_rebind exists.
#   sh patch-usbdev.sh check | apply | revert
set -eu
STOCK_MD5=91cc5ccf30e6f6a4f89e74e7f3c384ef
FILES="/kvmapp/scripts/usbdev.sh /dev/shm/kvmapp/scripts/usbdev.sh"
BK=/root/mios-usbdev-backup
mode=${1:-check}
case "$mode" in
check)
  for f in $FILES; do md5sum "$f"; done
  grep -n 'dwc3/unbind\|dwc3/bind\|MIOS-REBIND' /kvmapp/scripts/usbdev.sh ;;
apply)
  for f in $FILES; do
    sum=$(md5sum "$f" | cut -d' ' -f1)
    [ "$sum" = "$STOCK_MD5" ] || { echo "$f: md5 $sum is not the stock $STOCK_MD5; refusing"; exit 3; }
  done
  mkdir -p "$BK"; cp -a /kvmapp/scripts/usbdev.sh "$BK/usbdev.sh.stock"
  for f in $FILES; do
    awk '
      /^    echo "8000000.dwc3" > \/sys\/bus\/platform\/drivers\/dwc3\/unbind$/ {
        print "    # MIOS-REBIND: only when the gadget could not be torn down cleanly"
        print "    if [ -d \"$GADGET_PATH\" ] || [ -e /etc/kvm/mios_force_dwc3_rebind ]; then"
        print "        echo \"gadget not removed cleanly; rebinding the USB controller\""
        print "        echo \"8000000.dwc3\" > /sys/bus/platform/drivers/dwc3/unbind"
        getline
        print "        echo \"8000000.dwc3\" > /sys/bus/platform/drivers/dwc3/bind"
        print "    fi"
        next
      }
      { print }' "$f" > "$f.mios" && chmod --reference="$f" "$f.mios" && mv -f "$f.mios" "$f"
    bash -n "$f"
  done
  sync; echo "patched (backup $BK/usbdev.sh.stock)"; grep -n -A6 'MIOS-REBIND' /kvmapp/scripts/usbdev.sh ;;
revert)
  for f in $FILES; do cp -a "$BK/usbdev.sh.stock" "$f"; done; sync; md5sum $FILES ;;
*) echo "usage: $0 check|apply|revert"; exit 2 ;;
esac
