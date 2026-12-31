import QtQuick 2.12

// One line to type in.
Rectangle {
    id: field

    property alias text: input.text
    property alias input: input
    property string placeholder: ""
    // For addresses and codes: as typed, without capitals and suggestions.
    property bool exact: false
    // With a button that puts in what was copied.
    property bool pasteable: false
    signal edited(string text)
    signal accepted()
    signal done()

    width: parent ? parent.width : 0
    height: input.height + 2 * Theme.spacing(3)
    radius: Theme.radius
    color: Theme.background
    border { width: Theme.line; color: input.activeFocus ? Theme.primary : Theme.border }

    TextInput {
        id: input
        x: Theme.spacing(3)
        anchors.verticalCenter: parent.verticalCenter
        width: parent.width - 2 * x - (field.pasteable ? paste.width : 0)
        clip: true
        color: Theme.text
        selectionColor: Theme.primary
        selectedTextColor: Theme.primaryText
        selectByMouse: true
        font { pixelSize: Theme.fontBody; family: field.exact ? Theme.mono : Qt.application.font.family }
        inputMethodHints: field.exact ? Qt.ImhNoAutoUppercase | Qt.ImhNoPredictiveText : Qt.ImhNone
        onTextEdited: field.edited(text)
        onActiveFocusChanged: if (!activeFocus) field.done()
        onAccepted: { focus = false; field.accepted(); }
        PointHandler {
            onActiveChanged: if (active) editing.pressed(point.position); else editing.released();
            onPointChanged: if (active) editing.moved(point.position)
        }
    }
    Label {
        x: input.x
        width: input.width
        anchors.verticalCenter: parent.verticalCenter
        visible: input.text === "" && input.preeditText === ""
        muted: true
        lineHeight: 1
        text: field.placeholder
        elide: Text.ElideRight
        wrapMode: Text.NoWrap
        font: input.font
    }
    Item {
        id: paste
        visible: field.pasteable
        anchors { right: parent.right; verticalCenter: parent.verticalCenter }
        width: Theme.u(44)
        height: parent.height
        Glyph { anchors.centerIn: parent; width: Theme.u(20); weight: 2; name: "paste"; color: Theme.textMuted }
        MouseArea {
            anchors.fill: parent
            onClicked: {
                input.text = host.pasted().trim();
                field.edited(input.text);
            }
        }
    }
    Editing {
        id: editing
        anchors.fill: parent
        z: -2
        input: input
        onEdited: field.edited(input.text)
    }
    // The edge around the text is the field too.
    MouseArea {
        anchors.fill: parent
        z: -1
        onClicked: input.forceActiveFocus()
        onPressAndHold: editing.hold(mouse.x - input.x, input.height / 2)
    }
}
