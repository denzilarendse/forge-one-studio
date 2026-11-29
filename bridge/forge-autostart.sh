#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BOOT_DIR="$HOME/.termux/boot"
BOOT_FILE="$BOOT_DIR/forge-one-studio.sh"

action="${1:-install}"
case "$action" in
  install)
    mkdir -p "$BOOT_DIR"
    cat > "$BOOT_FILE" <<BOOT
#!/data/data/com.termux/files/usr/bin/bash
sleep 6
exec "$HERE/forge-daemon.sh" start
BOOT
    chmod 700 "$BOOT_FILE"
    echo "Forge autostart entry installed: $BOOT_FILE"
    echo "For boot-time launch, install/open the Termux:Boot companion once and allow Termux to run in the background."
    ;;
  remove)
    rm -f "$BOOT_FILE"
    echo "Forge autostart entry removed."
    ;;
  status)
    if [ -x "$BOOT_FILE" ]; then
      echo "INSTALLED $BOOT_FILE"
    else
      echo "NOT_INSTALLED"
      exit 1
    fi
    ;;
  *) echo "Usage: $0 {install|remove|status}" >&2; exit 2 ;;
esac
