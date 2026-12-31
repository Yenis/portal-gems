import QtQuick 2.12

/*
 * What a TextInput or TextEdit lacks, as the plain versions have no menu:
 * pressing long, or selecting something, offers to cut, copy and paste. The
 * menu itself is in Shell.qml, over everything.
 *
 * It lies under the input and gets no touch. The input's own PointHandler
 * tells it of the finger: that one only watches. A TapHandler knows a long
 * press by itself, but keeps every tap from the input in Qt 5.15, and nothing
 * can be typed then.
 */
Item {
    id: editing

    property Item input
    property bool multiline: false
    // Something was cut or pasted.
    signal edited()

    readonly property bool live: input.activeFocus && visible
    readonly property bool selected: input.selectedText !== ""
    property bool held: false

    onLiveChanged: if (!live) close()
    Component.onDestruction: close()

    function close() { if (App.editing === editing) App.editing = null; }

    // At a place in the input.
    function hold(x, y) {
        input.forceActiveFocus();
        // What the keyboard still holds back belongs to the text.
        Qt.inputMethod.commit();
        var position = multiline ? input.positionAt(x, y) : input.positionAt(x);
        var there = input.positionToRectangle(position);
        input.cursorPosition = position;
        // On a word that one is meant, beside the text only the place.
        if (Math.abs(x - there.x) < Theme.u(24) && y < there.y + there.height + Theme.u(12))
            input.selectWord();
        from = input.selectionStart;
        to = input.selectionEnd;
        held = true;
        App.editing = editing;
    }

    function cut() {
        input.cut();
        close();
        edited();
    }
    function copy() {
        input.copy();
        close();
    }
    function paste() {
        var text = host.pasted();
        if (!multiline)
            text = text.trim().replace(/\s*[\r\n]+\s*/g, " ");
        Qt.inputMethod.commit();
        input.remove(input.selectionStart, input.selectionEnd);
        var end = input.cursorPosition + text.length;
        input.insert(input.cursorPosition, text);
        input.cursorPosition = Math.min(end, input.length);
        close();
        edited();
    }
    function selectAll() { input.selectAll(); }

    // The finger on the input: down, about, and up again.
    property point spot
    property int from: 0
    property int to: 0
    function pressed(at) {
        held = false;
        App.editing = null;
        spot = at;
        wait.restart();
    }
    function moved(at) {
        if (Math.abs(at.x - spot.x) > Theme.u(10) || Math.abs(at.y - spot.y) > Theme.u(10))
            wait.stop();
    }
    Timer { id: wait; interval: 600; onTriggered: editing.hold(editing.spot.x, editing.spot.y) }
    function released() {
        wait.stop();
        if (held)
            input.select(from, to); // A finger that moved a little has spoiled it.
        else if (selected && live)
            App.editing = editing;
    }
}
