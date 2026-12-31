import QtQuick 2.12

// The title of a page, with an arrow back unless there is no way back now.
Item {
    id: header

    property string title
    property bool arrow: true

    width: parent ? parent.width : 0
    height: Math.max(heading.height, Theme.u(40))

    Glyph {
        id: glyph
        visible: header.arrow
        width: Theme.u(28)
        anchors.verticalCenter: parent.verticalCenter
        name: "back"
    }
    MouseArea {
        visible: header.arrow
        anchors.centerIn: glyph
        width: Theme.u(52)
        height: width
        onClicked: App.back()
    }
    Label {
        id: heading
        x: header.arrow ? glyph.width + Theme.spacing(2) : 0
        width: parent.width - x
        anchors.verticalCenter: parent.verticalCenter
        text: header.title
        font { pixelSize: Theme.fontTitle; weight: Font.Bold }
        maximumLineCount: 2
        elide: Text.ElideRight
    }
}
