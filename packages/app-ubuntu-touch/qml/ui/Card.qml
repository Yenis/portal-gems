import QtQuick 2.12

// One subject of a page: its title, and below it what is put in.
Rectangle {
    id: card

    property string title: ""
    // Beside the title, at the far end.
    property alias corner: cornerSlot.data
    default property alias content: column.data

    width: parent ? parent.width : 0
    height: column.height + 2 * column.y
    radius: Theme.radiusLarge
    color: Theme.surface
    border { width: Theme.line; color: Theme.border }

    Column {
        id: column
        x: Theme.spacing(5)
        y: Theme.spacing(5)
        width: card.width - 2 * x
        spacing: Theme.spacing(3)

        Item {
            visible: card.title !== ""
            width: parent.width
            height: Math.max(heading.height, cornerSlot.childrenRect.height)
            Label {
                id: heading
                width: parent.width - cornerSlot.width - Theme.spacing(2)
                anchors.verticalCenter: parent.verticalCenter
                text: card.title
                font { pixelSize: Theme.fontSubtitle; weight: Font.DemiBold }
            }
            Item {
                id: cornerSlot
                anchors { right: parent.right; verticalCenter: parent.verticalCenter }
                width: childrenRect.width
                height: childrenRect.height
            }
        }
    }
}
