import QtQuick 2.12

/*
 * One message of a chat, ours on the right. Pressing it long offers to copy
 * it: as text to select, it would keep the list from being scrolled.
 */
Item {
    id: row

    property bool mine
    property string said
    property double atMs
    property string under
    property bool failed
    property string action   // "retry", "cancel" or ""
    signal acted()
    // A tap on nothing in particular.
    signal left()

    readonly property real most: width * 0.85

    function time() {
        var at = new Date(atMs), region = Qt.locale();
        if (region.name.split("_")[0] !== App.language)
            region = Qt.locale(App.language);
        var clock = at.toLocaleTimeString(region, Locale.ShortFormat);
        return at.toDateString() === new Date().toDateString() ? clock
            : at.toLocaleDateString(region, "d MMM") + ", " + clock;
    }

    height: bubble.height + Theme.spacing(1) + below.height

    Rectangle {
        id: bubble

        // What the menu of Shell.qml asks for.
        readonly property string text: row.said
        readonly property var input: ({ readOnly: true, length: 0, selectedText: "" })
        readonly property bool selected: true
        function copy() {
            host.copy(row.said);
            App.editing = null;
        }
        Component.onDestruction: if (App.editing === bubble) App.editing = null

        x: row.mine ? row.width - width : 0
        width: words.width + 2 * Theme.spacing(3)
        height: words.height + 2 * Theme.spacing(2)
        radius: Theme.radius
        color: row.mine ? Theme.primary : Theme.codeBg
        opacity: App.editing === bubble ? 0.7 : 1

        Label {
            id: words
            x: Theme.spacing(3)
            y: Theme.spacing(2)
            width: Math.min(implicitWidth, row.most - 2 * x)
            text: row.said
            color: row.mine ? Theme.primaryText : Theme.text
        }
        MouseArea {
            anchors.fill: parent
            onClicked: row.left()
            onPressAndHold: App.editing = bubble
        }
    }

    Row {
        id: below
        x: row.mine ? row.width - width : 0
        y: bubble.height + Theme.spacing(1)
        spacing: Theme.spacing(2)

        Label {
            width: Math.min(implicitWidth, row.most - (act.visible ? act.width + below.spacing : 0))
            horizontalAlignment: row.mine ? Text.AlignRight : Text.AlignLeft
            font.pixelSize: Theme.fontSmall
            color: row.failed ? Theme.danger : Theme.textMuted
            text: row.time() + (row.under ? "  " + row.under : "")
        }
        Label {
            id: act
            signal clicked()
            onClicked: row.acted()
            visible: row.action !== ""
            font { pixelSize: Theme.fontSmall; weight: Font.DemiBold }
            color: Theme.primary
            text: row.action ? App.t("common." + row.action) : ""
            MouseArea {
                anchors { fill: parent; margins: -Theme.u(10) }
                onClicked: parent.clicked()
            }
        }
    }
}
