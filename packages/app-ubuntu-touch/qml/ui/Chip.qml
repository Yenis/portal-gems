import QtQuick 2.12

// A small button among others.
Rectangle {
    id: chip

    property string text
    property bool on: false
    signal clicked()

    width: caption.width + 2 * Theme.spacing(3)
    height: Theme.u(36)
    radius: height / 2
    color: on ? Theme.codeBg : "transparent"
    border { width: Theme.line; color: on ? Theme.primary : Theme.border }
    opacity: area.pressed ? 0.75 : 1

    Label {
        id: caption
        anchors.centerIn: parent
        text: chip.text
        font.pixelSize: Theme.fontSmall
        wrapMode: Text.NoWrap
    }
    MouseArea { id: area; anchors.fill: parent; onClicked: chip.clicked() }
}
