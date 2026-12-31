import QtQuick 2.12
import QtQuick.Window 2.12

/*
 * A page: its title, with an arrow back unless it is the first, and below it
 * what is put in, one column that scrolls. The title and the arrow stay where
 * they are, but on the first page, which has no way back. The field that is
 * typed in stays above the keyboard.
 */
Flickable {
    id: page

    property string title: ""
    property bool first: false
    // Something goes on that going back would end: only its button ends it.
    property bool locked: false
    default property alias content: column.data

    // How much the title covers of what is scrolled. A phone on its side with
    // the keyboard shown has no room for that: there it scrolls along.
    readonly property bool _stays: !first && height > Theme.u(240)
    readonly property real _covered: _stays ? bar.height : 0

    contentWidth: width
    contentHeight: column.y + column.height + Theme.spacing(8)
    boundsBehavior: Flickable.StopAtBounds
    clip: true

    // Scrolls so that `item` is seen, `above` away from the title.
    function show(item, above) {
        var at = item.mapToItem(contentItem, 0, 0).y - _covered - (above || 0);
        contentY = Math.max(0, Math.min(at, contentHeight - height));
    }

    function _keepInSight() {
        var item = page.Window.activeFocusItem;
        for (var up = item; up && up !== column; up = up.parent) {}
        if (!up || item.cursorRectangle === undefined)
            return;
        var top = item.mapToItem(contentItem, 0, 0).y - Theme.spacing(4);
        // With the button that mostly comes right below it.
        var bottom = Math.min(top + item.height + 2 * Theme.spacing(4) + Theme.u(56), contentHeight);
        if (bottom > contentY + height)
            contentY = bottom - height;
        else if (top < contentY + _covered)
            contentY = Math.max(0, top - _covered);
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
        y: bar.height + Theme.spacing(3)
        spacing: Theme.spacing(5)
    }

    Rectangle {
        id: bar
        parent: page
        z: 1
        y: page._stays ? 0 : -page.contentY
        width: page.width
        height: header.height + Theme.spacing(5) + Theme.spacing(2)
        color: Theme.background
        // What is scrolled under it is not to be tapped through it.
        MouseArea { anchors.fill: parent; onClicked: page.forceActiveFocus() }
        Header {
            id: header
            x: column.x
            y: Theme.spacing(5)
            width: column.width
            title: page.title
            arrow: !page.first && !page.locked
        }
        Rectangle {
            visible: page._stays && page.contentY > 0
            anchors.bottom: parent.bottom
            width: parent.width
            height: Theme.line
            color: Theme.border
        }
    }
}
