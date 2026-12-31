import QtQuick 2.12

// `ghost` for all but the one thing a card is there for.
Rectangle {
    id: button

    property string text
    property bool ghost: false
    property bool danger: false
    // One of several in a row; `natural` is the width it needs.
    property bool compact: false
    readonly property real natural: caption.implicitWidth + 2 * Theme.spacing(3)
    // The field that is typed in keeps the keyboard.
    property bool keepsTyping: false
    signal clicked()

    width: parent ? parent.width : 0
    height: caption.height + 2 * Theme.spacing(compact ? 2.5 : 3.5)
    radius: Theme.radius
    color: ghost ? "transparent" : Theme.primary
    border { width: ghost ? Theme.line : 0; color: Theme.border }
    opacity: !enabled ? 0.45 : area.pressed ? 0.75 : 1

    Label {
        id: caption
        anchors.centerIn: parent
        width: parent.width - 2 * Theme.spacing(button.compact ? 1 : 3)
        horizontalAlignment: Text.AlignHCenter
        text: button.text
        color: button.danger ? Theme.danger : button.ghost ? Theme.text : Theme.primaryText
        font { weight: Font.DemiBold; pixelSize: button.compact ? Theme.fontSmall : Theme.fontBody }
    }
    MouseArea {
        id: area
        anchors.fill: parent
        onClicked: {
            // What was being typed is done, and the keyboard goes.
            if (!button.keepsTyping)
                button.forceActiveFocus();
            button.clicked();
        }
    }
}
