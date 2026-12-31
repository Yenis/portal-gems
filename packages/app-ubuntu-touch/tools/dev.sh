#!/bin/bash
# Builds "PortalGems Test", puts it on a phone connected over adb and drives
# it there, through the lines qml/Remote.qml reads. After GemPlayer's script.
#
#   tools/dev.sh build             build the click for the phone, core's tests included
#   tools/dev.sh deploy            build, install, start
#   tools/dev.sh computer          build it for this computer, for scripts/*-smoke.py
#   tools/dev.sh restart           start the app anew
#   tools/dev.sh cmd <command...>  send one command, e.g. cmd pair-host (qml/Drive.qml, Remote.qml)
#   tools/dev.sh log [lines]       the end of the app's log
#   tools/dev.sh wait <text> [s]   wait for a new log line with that text
#   tools/dev.sh switch <app id>   bring another app to the front
#   tools/dev.sh remove            take the test app off the phone, with its files
#
# The phone has to be unlocked with its screen on.

set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$APP_DIR/../.." && pwd)"
PACKAGE=portal-gems-test.yenis
VERSION=$(sed -n 's/^project(portal-gems VERSION \([0-9.]*\).*/\1/p' "$APP_DIR/CMakeLists.txt")
CACHE=/home/phablet/.cache/$PACKAGE
SESSION='export XDG_RUNTIME_DIR=/run/user/$(id -u); export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus;'

switch_to() {
    adb shell "$SESSION timeout 5 gdbus call --session --dest com.lomiri.URLDispatcher \
        --object-path /com/lomiri/URLDispatcher --method com.lomiri.URLDispatcher.DispatchURL \
        'application:///$1.desktop' ''" > /dev/null
}

# By its working folder: the release has a program of the same name.
stop() {
    adb shell 'for p in $(pgrep -x portal-gems); do
        case "$(readlink /proc/$p/cwd)" in *'$PACKAGE'*) kill -CONT $p; kill $p;; esac; done; true'
}

restart() {
    stop
    sleep 1
    adb shell "mkdir -p $CACHE; : > $CACHE/remote.txt; rm -f $CACHE/log.txt"
    switch_to "${PACKAGE}_portal-gems_$VERSION"
}

build() {
    cd "$APP_DIR"
    node js/build.mjs --tests
    # The review's one finding is that the app is unconfined, which it is.
    CLICKABLE_BUILD_ARGS="-DPG_TEST=ON" clickable build --arch arm64 --accept-review-errors
}

case "${1:-}" in
    build) build ;;
    computer)
        # Only Clickable's image has the phone's Qt. Its QML is read from here.
        cd "$APP_DIR"
        mkdir -p build/desktop
        docker run --rm --init -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$REPO:$REPO" \
            -w "$APP_DIR/build/desktop" clickable/amd64-ut24.04-2.x-amd64 bash -c "
                cmake -DCMAKE_BUILD_TYPE=Release -DPG_TEST=ON -DPG_QML_DIR='$APP_DIR/qml' '$APP_DIR' &&
                cmake --build . -j3" ;;
    deploy)
        build
        # Not "the newest click there is": exactly the one just built.
        click="$APP_DIR/build/aarch64-linux-gnu/app/${PACKAGE}_${VERSION}_arm64.click"
        [ -n "$(find "$click" -mmin -10)" ] || { echo "no fresh $click" >&2; exit 1; }
        adb push "$click" /home/phablet/pg-test.click > /dev/null
        adb shell "gdbus call --system --dest com.lomiri.click --object-path /com/lomiri/click \
            --method com.lomiri.click.Install /home/phablet/pg-test.click; rm /home/phablet/pg-test.click"
        restart ;;
    restart) restart ;;
    cmd)
        shift
        printf '%s\n' "$*" | adb shell "cat >> $CACHE/remote.txt"
        sleep 0.6 ;;
    log) adb shell "tail -n ${2:-30} $CACHE/log.txt" | cut -c1-600 ;;
    wait)
        for _ in $(seq "${3:-30}"); do
            adb shell "grep -a -- '$2' $CACHE/log.txt" | tail -1 | grep . && exit 0
            sleep 1
        done
        echo "not seen: $2" >&2; exit 1 ;;
    switch) switch_to "$2" ;;
    remove)
        stop
        adb shell "gdbus call --system --dest com.lomiri.click --object-path /com/lomiri/click \
            --method com.lomiri.click.Remove $PACKAGE
            rm -rf $CACHE /home/phablet/.local/share/$PACKAGE /home/phablet/.config/$PACKAGE" ;;
    *) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
