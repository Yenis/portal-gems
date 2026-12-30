import QtQuick 2.12
import QtQuick.Window 2.12
import "js/core.js" as Shared

/*
 * The trial app (docs/UBUNTU-TOUCH-HANDOFF.md, section 7, step 1): shows on
 * the phone whether the engine, the shared code, the files and the
 * background work as planned. It is replaced by the app in step 3.
 *
 * It is driven over adb by lines in ~/.cache/<package>/remote.txt,
 * "<number> <command> [argument]"; tools/dev.sh writes them.
 */
Window {
    id: win
    width: 400
    height: 760
    visible: true
    color: "#0b0f1a"
    title: "PortalGems Test"

    // Pixels per point, near enough for a trial: the phone's screen is dense.
    readonly property real u: Math.max(1, Math.min(width, height) / 400)
    readonly property var core: Shared.Core
    property int transfer: 0
    property string code: ""
    property double beat: 0
    property int lastPercent: -1

    function say(line) {
        host.log(line);
        lines.insert(0, { line: line });
        if (lines.count > 200)
            lines.remove(200);
    }

    // Our own server, as the apps have it by default.
    readonly property var server: ({
        rendezvousUrl: core.PORTALGEMS_RENDEZVOUS_URL, transitUrl: core.PORTALGEMS_TRANSIT_URL
    })

    function start(method, args) {
        if (method !== "acceptReceive")
            transfer = engine.newId();
        lastPercent = -1;
        args.server = server;
        say("CALL " + method + " " + transfer);
        engine.call(transfer, method, args);
    }

    Connections {
        target: engine
        function onEvent(id, event) {
            if (event.event === "progress") {
                var percent = event.total ? Math.floor(event.done * 100 / event.total) : 100;
                if (percent < 100 && percent < lastPercent + 5)
                    return;
                lastPercent = percent;
            }
            if (event.event === "code")
                win.code = event.code;
            say("EVENT " + id + " " + JSON.stringify(event));
        }
    }

    // A gap between two beats is a time in which the app was frozen.
    Timer {
        interval: 500
        repeat: true
        running: true
        onTriggered: {
            var now = Date.now();
            if (win.beat && now - win.beat > 2500)
                say("FROZEN for " + (now - win.beat) + " ms");
            win.beat = now;
        }
    }

    Connections {
        target: Qt.application
        function onStateChanged() {
            say("STATE " + ({ 0: "suspended", 1: "hidden", 2: "inactive", 4: "active" })[Qt.application.state]);
        }
    }

    Loader { id: background; source: "platform/BackgroundRunning.qml" }
    Loader { id: screenOn; source: "platform/ScreenOn.qml" }
    Loader {
        id: hub
        source: "platform/ContentImport.qml"
        onLoaded: item.incoming.connect(function(items) {
            say("SHARED " + JSON.stringify(items));
            for (var i = 0; i < items.length; i++) {
                var path = decodeURIComponent(items[i].url.replace("file://", ""));
                var folder = path.substring(0, path.lastIndexOf("/"));
                say("SHARED FILE " + JSON.stringify(host.list(folder)));
            }
        })
    }

    // Core's own tests, in this engine. `which`: "models" for the two that
    // take long, "rest" for the others.
    function runTests(which) {
        var component = Qt.createComponent("CoreTests.qml");
        if (component.status !== Component.Ready)
            return say("no tests in this build: " + component.errorString());
        component.createObject(win).run(function(line) { say("TEST " + line); }, which);
    }

    // One HMAC, as every pairing and chat code takes, by the shared code and
    // by Qt: the same bytes, and how long 300 of them last.
    function speed() {
        var key = new Uint8Array(32), data = new Uint8Array(40);
        for (var i = 0; i < 32; i++) key[i] = i * 7;
        for (i = 0; i < 40; i++) data[i] = i;
        var hex = function(b) { return Array.prototype.map.call(new Uint8Array(b), function(x) { return (x < 16 ? "0" : "") + x.toString(16); }).join(""); };
        var from = Date.now();
        for (i = 0; i < 300; i++) var mine = core.hmac(core.sha256, key, data);
        var between = Date.now();
        for (i = 0; i < 300; i++) var qt = host.hmacSha256(key.buffer, data.buffer);
        say("SPEED 300 HMACs: shared code " + (between - from) + " ms, Qt " + (Date.now() - between)
            + " ms, same " + (hex(mine) === hex(qt)) + " " + hex(mine).substring(0, 16));
    }

    function run(command, argument) {
        if (command === "tests") runTests(argument);
        else if (command === "send") start("sendFile", { path: argument });
        else if (command === "sendfolder") start("sendFolder", { path: argument });
        else if (command === "request") start("requestReceive", { code: argument });
        else if (command === "accept") start("acceptReceive", { destDir: argument || host.downloads });
        else if (command === "cancel") engine.cancel(transfer);
        else if (command === "exempt") { background.item.setExempt(argument === "1"); say("EXEMPT " + background.item.exempt); }
        else if (command === "screen") { screenOn.item.on = argument === "1"; say("SCREEN " + screenOn.item.on); }
        else if (command === "list") say("LIST " + JSON.stringify(host.list(argument || host.downloads)));
        else if (command === "speed") speed();
        else if (command === "code") say("CODE " + core.deriveCode(argument, 1, 0));
        else say("no command " + command);
    }

    Timer {
        property string last: ""
        interval: 400
        repeat: true
        running: true
        onTriggered: {
            var line = host.readText(host.cache + "/remote.txt").trim();
            if (line === last)
                return;
            last = line;
            var parts = line.split(" ");
            // The line left from before the app started is old.
            if (parts[0] !== "0")
                run(parts[1], parts.slice(2).join(" "));
        }
    }

    Component.onCompleted: {
        core.connect(host);
        say("START " + Qt.application.name + " " + Qt.application.version
            + " exempt " + (background.item ? background.item.exempt : "?")
            + " screen " + (screenOn.item !== null) + " hub " + (hub.item !== null));
    }

    component Key: Rectangle {
        property alias text: label.text
        signal clicked()
        width: label.width + 24 * u
        height: 44 * u
        radius: 8 * u
        color: area.pressed ? "#3b82f6" : "#1e293b"
        Text { id: label; anchors.centerIn: parent; color: "white"; font.pixelSize: 15 * u }
        MouseArea { id: area; anchors.fill: parent; onClicked: parent.clicked() }
    }

    Column {
        anchors { fill: parent; margins: 12 * u; topMargin: 40 * u }
        spacing: 10 * u

        Text { text: "PortalGems Test"; color: "white"; font.pixelSize: 22 * u }
        Text { text: win.code; color: "#7dd3fc"; font.pixelSize: 20 * u }
        Flow {
            width: parent.width
            spacing: 8 * u
            Key { text: "Core tests"; onClicked: runTests("rest") }
            Key { text: "List Downloads"; onClicked: run("list", "") }
            Key { text: "Cancel"; onClicked: run("cancel", "") }
            Key {
                text: "Keep running: " + (background.item && background.item.exempt ? "on" : "off")
                onClicked: run("exempt", background.item.exempt ? "0" : "1")
            }
        }
        ListView {
            width: parent.width
            height: parent.height - y
            clip: true
            model: ListModel { id: lines }
            delegate: Text {
                width: ListView.view.width
                text: line
                color: "#cbd5e1"
                font.pixelSize: 12 * u
                wrapMode: Text.WrapAnywhere
            }
        }
    }
}
