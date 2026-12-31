import QtQuick 2.12

// One line to tap: a choice among several, or what opens a list of them.
Rectangle {
    id: row

    property string text
    property string hint: ""
    property bool chosen: false
    // Drawn at the end while it is not chosen.
    property string glyph: ""
    signal clicked()

    width: parent ? parent.width : 0
    height: texts.height + 2 * Theme.spacing(3)
    radius: Theme.radius
    color: chosen ? Theme.codeBg : "transparent"
    border { width: Theme.line; color: chosen ? Theme.primary : Theme.border }
    opacity: !enabled ? 0.45 : area.pressed ? 0.75 : 1

    Column {
        id: texts
        x: Theme.spacing(3)
        anchors.verticalCenter: parent.verticalCenter
        width: parent.width - 2 * x - mark.width - Theme.spacing(2)
        Label { width: parent.width; text: row.text }
        Label {
            visible: row.hint !== ""
            width: parent.width
            muted: true
            text: row.hint
            font.pixelSize: Theme.fontSmall
        }
    }
    Glyph {
        id: mark
        anchors { right: parent.right; rightMargin: Theme.spacing(3); verticalCenter: parent.verticalCenter }
        width: Theme.u(20)
        visible: row.chosen || row.glyph !== ""
        name: row.chosen ? "check" : row.glyph
        color: row.chosen ? Theme.primary : Theme.textMuted
    }
    MouseArea {
        id: area
        anchors.fill: parent
        onClicked: {
            row.forceActiveFocus();
            row.clicked();
        }
    }
}
