import QtQuick 2.12

/*
 * Lies over a TextInput or TextEdit, whose plain versions have no menu:
 * pressing long, or selecting something, offers to cut, copy and paste. It
 * only watches the finger; the text under it gets every touch. The menu
 * itself is in Shell.qml, over everything.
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

    function hold(x, y) {
        input.forceActiveFocus();
        // What the keyboard still holds back belongs to the text.
        Qt.inputMethod.commit();
        var at = mapToItem(input, x, y);
        var position = multiline ? input.positionAt(at.x, at.y) : input.positionAt(at.x);
        var there = input.positionToRectangle(position);
        input.cursorPosition = position;
        // On a word that one is meant, beside the text only the place.
        if (Math.abs(at.x - there.x) < Theme.u(24) && at.y < there.y + there.height + Theme.u(12))
            input.selectWord();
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

    TapHandler { onLongPressed: editing.hold(point.position.x, point.position.y) }
    PointHandler {
        property int from: 0
        property int to: 0
        onActiveChanged: {
            if (active) {
                editing.held = false;
                editing.close();
            } else if (editing.held) {
                // A finger that moved a little has spoiled the selection.
                input.select(from, to);
            } else if (editing.selected && editing.live) {
                App.editing = editing;
            }
        }
        readonly property bool holding: editing.held
        onHoldingChanged: {
            from = editing.input.selectionStart;
            to = editing.input.selectionEnd;
        }
    }
}
