import QtQuick 2.12

// `ghost` for all but the one thing a card is there for.
Rectangle {
    id: button

    property string text
    property bool ghost: false
    property bool danger: false
    signal clicked()

    width: parent ? parent.width : 0
    height: caption.height + 2 * Theme.spacing(3.5)
    radius: Theme.radius
    color: ghost ? "transparent" : Theme.primary
    border { width: ghost ? Theme.line : 0; color: Theme.border }
    opacity: !enabled ? 0.45 : area.pressed ? 0.75 : 1

    Label {
        id: caption
        anchors.centerIn: parent
        width: parent.width - 2 * Theme.spacing(3)
        horizontalAlignment: Text.AlignHCenter
        text: button.text
        color: button.danger ? Theme.danger : button.ghost ? Theme.text : Theme.primaryText
        font.weight: Font.DemiBold
    }
    MouseArea {
        id: area
        anchors.fill: parent
        onClicked: {
            // What was being typed is done, and the keyboard goes.
            button.forceActiveFocus();
            button.clicked();
        }
    }
}
