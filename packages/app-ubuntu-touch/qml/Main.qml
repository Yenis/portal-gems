import QtQuick 2.12
import QtQuick.Window 2.12
import "js/core.js" as Shared

/*
 * The trial app (docs/UBUNTU-TOUCH-HANDOFF.md, section 7, step 1): shows on
 * the phone whether the engine, the shared code, the files and the
 * background work as planned. It is replaced by the app in step 3.
 *
 * It is driven by lines added to remote.txt in its cache folder, a command
 * and its argument each: over adb by tools/dev.sh, on the computer by the
 * smoke tests. Pairing, transfers and chat are in Drive.qml.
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
    property double beat: 0

    function say(line) {
        host.log(line);
        lines.insert(0, { line: line });
        if (lines.count > 200)
            lines.remove(200);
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

    // 300 codes, about what a chat works out for an hour's worth of messages.
    function speed() {
        var secret = core.createPairingPayload("x").secret, from = Date.now();
        for (var i = 0; i < 300; i++)
            core.deriveCode(secret, i);
        say("SPEED 300 codes: " + (Date.now() - from) + " ms");
    }

    function run(command, argument) {
        if (command === "tests") runTests(argument);
        else if (command === "exempt") { background.item.setExempt(argument === "1"); say("EXEMPT " + background.item.exempt); }
        else if (command === "screen") { screenOn.item.on = argument === "1"; say("SCREEN " + screenOn.item.on); }
        else if (command === "list") say("LIST " + JSON.stringify(host.list(argument || host.downloads)));
        else if (command === "speed") speed();
        else if (command === "quit") { say("QUIT"); Qt.quit(); }
        else if (!drive.item || !drive.item.run(command, argument)) say("no command " + command);
    }

    Loader {
        id: drive
        source: "Drive.qml"
        onLoaded: {
            item.core = core;
            item.say.connect(say);
        }
    }

    // Lines carried out. Those from before the app started are old, and are
    // counted before START is printed: a test sends its first right after.
    property int read: 0
    function commandLines() { return host.readText(host.cache + "/remote.txt").split("\n"); }

    Timer {
        interval: 200
        repeat: true
        running: true
        onTriggered: {
            var all = commandLines();
            for (; read < all.length - 1; read++) {
                var line = all[read], space = line.indexOf(" ");
                try {
                    run(space < 0 ? line : line.substring(0, space), space < 0 ? "" : line.substring(space + 1));
                } catch (e) {
                    say("ERROR " + line + ": " + e);
                }
            }
        }
    }

    Component.onCompleted: {
        core.connect(host);
        core.connectEngine(engine);
        read = commandLines().length - 1;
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
