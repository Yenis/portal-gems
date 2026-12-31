import QtQuick 2.12

// One line to type in.
Rectangle {
    id: field

    property alias text: input.text
    property alias input: input
    property string placeholder: ""
    // For addresses and codes: as typed, without capitals and suggestions.
    property bool exact: false
    signal edited(string text)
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
        width: parent.width - 2 * x
        clip: true
        color: Theme.text
        selectionColor: Theme.primary
        selectedTextColor: Theme.primaryText
        selectByMouse: true
        font { pixelSize: Theme.fontBody; family: field.exact ? Theme.mono : Qt.application.font.family }
        inputMethodHints: field.exact ? Qt.ImhNoAutoUppercase | Qt.ImhNoPredictiveText : Qt.ImhNone
        onTextEdited: field.edited(text)
        onActiveFocusChanged: if (!activeFocus) field.done()
        onAccepted: focus = false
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
    // The edge around the text is the field too.
    MouseArea {
        anchors.fill: parent
        z: -1
        onClicked: input.forceActiveFocus()
    }
}
