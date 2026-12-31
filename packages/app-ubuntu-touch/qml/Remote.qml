import QtQuick 2.12
import QtQuick.Window 2.12
import "ui"

/*
 * Drives a test build by lines added to remote.txt in its cache folder, a
 * command and its argument each: over adb by tools/dev.sh, on the computer by
 * the smoke tests. Pairing, transfers and chat are in Drive.qml.
 */
Item {
    id: remote

    property var win
    readonly property var core: App.core
    property double beat: 0

    function say(line) { host.log(line); }

    readonly property var commands: ({
        // --- The app as a finger would use it
        "tap": function(text) {
            var found = find(win.contentItem, text);
            if (!found)
                return say("NOT-THERE:" + text);
            found.clicked();
            say("TAPPED:" + text);
        },
        "there": function(text) {
            say("THERE:" + text + ":" + (find(win.contentItem, text) ? "yes" : "no"));
        },
        // Whether this can be read on the page, as a part of any text.
        "see": function(text) { say("SEE:" + (sees(win.contentItem, text) ? "yes" : "no")); },
        // The tick of a file or a folder in the browser.
        "tick": function(name) {
            var found = find(win.contentItem, name);
            if (!found || !found.ticked)
                return say("NOT-THERE:" + name);
            found.ticked();
            say("TICKED:" + name + ":" + found.picked);
        },
        // What a transfer's page has to show.
        "now": function() { say("NOW:" + JSON.stringify(top().now)); },
        "copied": function() { say("COPIED:" + host.pasted()); },
        "type": function(text) {
            win.activeFocusItem.text = text;
            // Boxes of several lines have no such signal.
            if (win.activeFocusItem.textEdited)
                win.activeFocusItem.textEdited();
        },
        // The field with this in it, or with this placeholder.
        "focus": function(text) {
            var field = find(win.contentItem, text, "placeholder") || find(win.contentItem, text);
            if (!field || !field.input)
                return say("NOT-THERE:" + text);
            field.input.forceActiveFocus();
            say("FOCUSED:" + text);
        },
        // A finger on the text of that field, for as long as a menu takes.
        "hold": function(text) { finger.press(text, 1000); },
        // A tap at a place in the window: x and y.
        "touch-at": function(place) {
            finger.at = Qt.point(place.split(" ")[0] * host.unit, place.split(" ")[1] * host.unit);
            finger.down(60);
        },
        // And a short one, as to begin typing.
        "touch": function(text) { finger.press(text, 60); },
        "content": function() {
            var input = win.activeFocusItem;
            say("CONTENT:" + JSON.stringify([input.text, input.selectedText]));
        },
        "copy": function(text) { host.copy(text); },
        "unfocus": function() { top().forceActiveFocus(); },
        "open-page": function(argument) {
            var name = argument.split(" ")[0];
            App.open(name, JSON.parse(argument.substring(name.length) || "{}"));
        },
        "back": function() { App.back(); },
        // The text with this key, in the language there is.
        "says": function(key) { say("SAYS:" + App.t(key)); },
        "page": function() { say("PAGE:" + App.pages.get(App.pages.count - 1).page + ":" + App.pages.count); },
        "theme": function(name) { Theme.choose(name); },
        "colors": function() { say("COLORS:" + Theme.background + ":" + Theme.text); },
        "scroll": function(y) {
            var view = top().view || top();
            view.contentY = view.originY + Math.min(y * host.unit, view.contentHeight - view.height);
        },
        // Where the thing with this text is in the window: x and y.
        "where": function(text) {
            var found = find(win.contentItem, text);
            if (!found)
                return say("NOT-THERE:" + text);
            var at = found.mapToItem(null, 0, 0);
            say("WHERE:" + text + ":" + Math.round(at.x / host.unit) + ":" + Math.round(at.y / host.unit));
        },
        "scrolled": function() { say("SCROLLED:" + Math.round((top().view || top()).contentY / host.unit)); },
        // Whether the last of it is seen.
        "at-end": function() { say("AT-END:" + (top().view || top()).atYEnd); },
        "keyboard": function() { say("KEYBOARD:" + !!(win.activeFocusItem && win.activeFocusItem.cursorRectangle)); },
        "size": function(size) {
            win.width = size.split("x")[0] * host.unit;
            win.height = size.split("x")[1] * host.unit;
        },
        "picture": function(path) {
            win.contentItem.grabToImage(function(result) {
                say("PICTURE:" + result.saveToFile(path));
            });
        },

        // --- What it stands on
        "tests": runTests,
        "exempt": function(on) { App.background.setExempt(on === "1"); say("EXEMPT " + App.runsOn); },
        // [{url, text}], as another app would share it.
        "share": function(items) {
            App.shared(JSON.parse(items), function() { say("SHARE-DONE:" + items); });
        },
        // As the system says it to an app that is left, and to one that is back.
        "state": function(state) {
            App.state = state === "back" ? Qt.ApplicationActive
                : state === "frozen" ? Qt.ApplicationSuspended : Qt.ApplicationInactive;
        },
        // "Keep running", where there is no such list.
        "runs-on": function(on) { App.background = on === "1" ? { exempt: true } : null; },
        "busy": function() { say("BUSY:" + App.busy); },
        "list": function(folder) { say("LIST " + JSON.stringify(files.look(folder || files.downloads, false, false))); },
        // 300 codes, about what a chat works out for an hour's worth of messages.
        "speed": function() {
            var secret = core.createPairingPayload("x").secret, from = Date.now();
            for (var i = 0; i < 300; i++)
                core.deriveCode(secret, i);
            say("SPEED 300 codes: " + (Date.now() - from) + " ms");
        },
        "quit": function() { say("QUIT"); Qt.quit(); }
    })

    function top() {
        var pages = win.contentItem.children[0].children;
        for (var i = pages.length - 1; i >= 0; i--) {
            if (pages[i].visible && pages[i].item)
                return pages[i].item;
        }
        return null;
    }

    // The visible thing with this text that can be tapped, or whose `property` it is.
    function find(item, text, property) {
        if (!item.visible)
            return null;
        if (item[property || "text"] === text && item.enabled && (property || item.clicked || item.input))
            return item;
        for (var i = item.children.length - 1; i >= 0; i--) {
            var found = find(item.children[i], text, property);
            if (found)
                return found;
        }
        return null;
    }

    function sees(item, text) {
        if (!item.visible)
            return false;
        if (typeof item.text === "string" && item.text.indexOf(text) >= 0)
            return true;
        for (var i = 0; i < item.children.length; i++) {
            if (sees(item.children[i], text))
                return true;
        }
        return false;
    }

    // Core's own tests, in this engine: the files whose names begin with `which`.
    function runTests(which) {
        var component = Qt.createComponent("CoreTests.qml");
        if (component.status !== Component.Ready)
            return say("no tests in this build: " + component.errorString());
        component.createObject(remote).run(function(line) { say("TEST " + line); }, which);
    }

    Timer {
        id: finger
        property var at
        function press(text, ms) {
            var field = find(win.contentItem, text, "placeholder") || find(win.contentItem, text);
            if (!field || !field.input)
                return say("NOT-THERE:" + text);
            at = (field.input.mapToItem ? field.input : field).mapToItem(null, 12 * host.unit, 10 * host.unit);
            down(ms);
        }
        function down(ms) {
            host.touch(win, at.x, at.y, true);
            interval = ms;
            start();
        }
        onTriggered: { host.touch(win, at.x, at.y, false); say("HELD"); }
    }

    // A gap between two beats is a time in which the app was frozen.
    Timer {
        interval: 500
        repeat: true
        running: true
        onTriggered: {
            var now = Date.now();
            if (remote.beat && now - remote.beat > 2500)
                say("FROZEN for " + (now - remote.beat) + " ms");
            remote.beat = now;
        }
    }

    Connections {
        target: Qt.application
        function onStateChanged() {
            say("STATE " + ({ 0: "suspended", 1: "hidden", 2: "inactive", 4: "active" })[Qt.application.state]);
        }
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

    function run(line) {
        var space = line.indexOf(" ");
        var command = space < 0 ? line : line.substring(0, space);
        var argument = space < 0 ? "" : line.substring(space + 1);
        if (commands[command])
            commands[command](argument);
        else if (!drive.item || !drive.item.run(command, argument))
            say("no command " + command);
    }

    Timer {
        interval: 200
        repeat: true
        running: true
        onTriggered: {
            var all = commandLines();
            for (; read < all.length - 1; read++) {
                try {
                    run(all[read]);
                } catch (e) {
                    say("ERROR " + all[read] + ": " + e);
                }
            }
        }
    }

    Component.onCompleted: {
        read = commandLines().length - 1;
        say("START " + Qt.application.name + " " + Qt.application.version
            + " exempt " + (App.background ? App.runsOn : "?"));
    }
}
