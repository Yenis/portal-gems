import QtQuick 2.12

// A one-time code, large enough to be read out.
Rectangle {
    property string code

    width: parent ? parent.width : 0
    height: text.height + 2 * Theme.spacing(4)
    radius: Theme.radius
    color: Theme.codeBg
    Label {
        id: text
        anchors.centerIn: parent
        width: parent.width - 2 * Theme.spacing(3)
        horizontalAlignment: Text.AlignHCenter
        text: parent.code
        font { family: Theme.mono; pixelSize: Theme.fontCode; weight: Font.Bold }
    }
}
