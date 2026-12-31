import QtQuick 2.12
import QtQuick.Window 2.12

/*
 * A page: its title, with an arrow back unless it is the first, and below it
 * what is put in, one column that scrolls. The field that is typed in stays
 * above the keyboard.
 */
Flickable {
    id: page

    property string title: ""
    property bool first: false
    default property alias content: column.data

    contentWidth: width
    contentHeight: column.height + Theme.spacing(5) + Theme.spacing(8)
    boundsBehavior: Flickable.StopAtBounds
    clip: true

    // Scrolls so that `item` is seen, `above` away from the top.
    function show(item, above) {
        var at = item.mapToItem(contentItem, 0, 0).y - (above || 0);
        contentY = Math.max(0, Math.min(at, contentHeight - height));
    }

    function _keepInSight() {
        var item = page.Window.activeFocusItem;
        for (var up = item; up && up !== column; up = up.parent) {}
        if (!up || item.cursorRectangle === undefined)
            return;
        var top = item.mapToItem(contentItem, 0, 0).y - Theme.spacing(4);
        var bottom = top + item.height + 2 * Theme.spacing(4);
        if (bottom > contentY + height)
            contentY = bottom - height;
        else if (top < contentY)
            contentY = Math.max(0, top);
    }
    onHeightChanged: Qt.callLater(_keepInSight)
    Connections {
        target: page.Window.window
        function onActiveFocusItemChanged() { Qt.callLater(page._keepInSight); }
    }

    // A tap beside everything ends typing.
    MouseArea {
        width: page.contentWidth
        height: page.contentHeight
        onClicked: page.forceActiveFocus()
    }

    Column {
        id: column
        // On a wide screen no line gets longer than it reads well.
        width: Math.min(page.width - 2 * Theme.spacing(5), Theme.u(600))
        x: (page.width - width) / 2
        y: Theme.spacing(5)
        spacing: Theme.spacing(5)

        Item {
            width: parent.width
            height: Math.max(heading.height, Theme.u(40))
            Glyph {
                id: arrow
                visible: !page.first
                width: Theme.u(28)
                anchors.verticalCenter: parent.verticalCenter
                name: "back"
            }
            MouseArea {
                visible: arrow.visible
                anchors.centerIn: arrow
                width: Theme.u(52)
                height: width
                onClicked: App.back()
            }
            Label {
                id: heading
                x: page.first ? 0 : arrow.width + Theme.spacing(2)
                width: parent.width - x
                anchors.verticalCenter: parent.verticalCenter
                text: page.title
                font { pixelSize: Theme.fontTitle; weight: Font.Bold }
            }
        }
    }
}
