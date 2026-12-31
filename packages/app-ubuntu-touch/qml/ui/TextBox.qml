import QtQuick 2.12

// Several lines: to write in, or `readOnly` to read and to select from.
Rectangle {
    id: box

    property alias text: input.text
    property alias input: input
    property alias readOnly: input.readOnly
    property string placeholder: ""
    // With the word the keyboard has not handed over yet.
    readonly property string whole: input.text.substring(0, input.cursorPosition) + input.preeditText
        + input.text.substring(input.cursorPosition)
    property real minimum: Theme.u(140)
    property real maximum: Theme.u(260)
    signal edited()

    width: parent ? parent.width : 0
    height: Math.max(minimum, Math.min(maximum, input.contentHeight + 2 * Theme.spacing(3)))
    radius: Theme.radius
    color: readOnly ? Theme.codeBg : Theme.background
    border {
        width: readOnly ? 0 : Theme.line
        color: input.activeFocus ? Theme.primary : Theme.border
    }

    Flickable {
        id: view
        anchors { fill: parent; margins: Theme.spacing(3) }
        contentHeight: input.height
        boundsBehavior: Flickable.StopAtBounds
        clip: true

        TextEdit {
            id: input
            width: view.width
            // All of the box is to be tapped, not only what is written.
            height: Math.max(contentHeight, view.height)
            wrapMode: TextEdit.Wrap
            textFormat: TextEdit.PlainText
            color: Theme.text
            selectionColor: Theme.primary
            selectedTextColor: Theme.primaryText
            selectByMouse: true
            font { pixelSize: Theme.fontBody; family: Qt.application.font.family }
            onTextChanged: box.edited()
            PointHandler {
                onActiveChanged: if (active) editing.pressed(point.position); else editing.released();
                onPointChanged: if (active) editing.moved(point.position)
            }
            // What is written stays in sight.
            onCursorRectangleChanged: {
                if (readOnly)
                    return;
                if (cursorRectangle.y < view.contentY)
                    view.contentY = cursorRectangle.y;
                else if (cursorRectangle.y + cursorRectangle.height > view.contentY + view.height)
                    view.contentY = cursorRectangle.y + cursorRectangle.height - view.height;
            }
        }
    }
    Label {
        x: view.x
        y: view.y
        visible: input.text === "" && input.preeditText === ""
        muted: true
        lineHeight: 1
        text: box.placeholder
    }
    Editing { id: editing; anchors.fill: parent; z: -2; input: input; multiline: true }
    MouseArea {
        anchors.fill: parent
        z: -1
        onClicked: input.forceActiveFocus()
    }
}
