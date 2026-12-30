#!/bin/bash
# How many open chats does this server carry? Run it as root ON the server,
# with mailbox-load.py beside it (docs/VPS-SETUP.md, "How much it carries"):
#
#     bash server-load-test.sh [stages]        default: 50,100,250,500
#
# It does not touch the running services. It starts a second mailbox server
# (database in memory) and a second Caddy, loads them from this same machine,
# and removes everything it made when it ends, also when interrupted. The
# machine is busy for a few minutes. It ends at the first stage whose replies
# take longer than a second.
#
# The load takes its share of the same processor, and there is no TLS in it.
set -euo pipefail

STAGES="${1:-50,100,250,500}"
TWIST="${TWIST:-/home/wormhole/venv/bin/twist}"
RUN_AS="${RUN_AS:-wormhole}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SERVER_PORT=4100
PROXY_PORT=4180

[ "$(id -u)" = 0 ] || { echo "Run it as root." >&2; exit 1; }
for need in "$TWIST" "$HERE/mailbox-load.py" "$(command -v caddy || echo caddy)"; do
    [ -e "$need" ] || { echo "Not found: $need" >&2; exit 1; }
done
if ss -tlnH "( sport = :$SERVER_PORT or sport = :$PROXY_PORT )" | grep -q .; then
    echo "Port $SERVER_PORT or $PROXY_PORT is in use." >&2; exit 1
fi

DIR="$(mktemp -d /var/tmp/pg-load.XXXXXX)"
cleanup() {
    systemctl stop pg-load-client pg-load-proxy pg-load-server 2>/dev/null || true
    systemctl reset-failed pg-load-client pg-load-proxy pg-load-server 2>/dev/null || true
    rm -rf "$DIR"
    echo "Removed everything the test had started."
}
trap cleanup EXIT
trap 'exit 130' INT TERM

echo "Preparing..."
python3 -m venv "$DIR/venv"
"$DIR/venv/bin/pip" -q --disable-pip-version-check install websockets psutil
cp "$HERE/mailbox-load.py" "$DIR/"
chmod -R a+rX "$DIR"

# Half the usual share of the processor against anything else that wants it, a
# ceiling on memory, and an end after 20 minutes whatever happens.
LIMITS=(-p CPUWeight=50 -p RuntimeMaxSec=1200 -p LimitNOFILE=65536)
systemd-run -q --unit=pg-load-server "${LIMITS[@]}" -p User="$RUN_AS" \
    -p MemoryMax=300M -p MemorySwapMax=0 \
    "$TWIST" --log-level=error wormhole-mailbox \
    --port "tcp:$SERVER_PORT:interface=127.0.0.1" --channel-db=:memory:
systemd-run -q --unit=pg-load-proxy "${LIMITS[@]}" -p User=nobody \
    -p MemoryMax=400M -p Environment=HOME=/nonexistent \
    "$(command -v caddy)" reverse-proxy \
    --from "http://127.0.0.1:$PROXY_PORT" --to "127.0.0.1:$SERVER_PORT"
for _ in $(seq 30); do
    curl -fsS -o /dev/null "http://127.0.0.1:$PROXY_PORT/" 2>/dev/null && break
    sleep 1
done
curl -fsS -o /dev/null "http://127.0.0.1:$PROXY_PORT/"

pid() { systemctl show -p MainPID --value "$1"; }
echo "Before: $(free -m | awk '/^Mem/ {print $7}') MB of memory available."
systemd-run -q --unit=pg-load-client --pipe --wait "${LIMITS[@]}" -p User=nobody \
    -p MemoryMax=300M \
    "$DIR/venv/bin/python" -u "$DIR/mailbox-load.py" \
    --url "ws://127.0.0.1:$PROXY_PORT/v1" --pid "$(pid pg-load-server)" \
    --proxy-pid "$(pid pg-load-proxy)" --chats "$STAGES" --seconds 30 --stop-ms 1000
echo "Swap reached by the test server: $(cat /sys/fs/cgroup/system.slice/pg-load-server.service/memory.swap.current 2>/dev/null || echo unknown) bytes."
