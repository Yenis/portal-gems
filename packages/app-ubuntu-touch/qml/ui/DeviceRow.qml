import QtQuick 2.12

/*
 * A paired device on the home page: what is done with it most beside its
 * name, and the rest below when it is opened. As in the Android app.
 */
Column {
    id: row

    property var device
    property bool opened: false
    property bool renaming: false
    signal toggled()
    signal renameAsked()
    signal renamed(string label)
    signal renameLeft()

    readonly property string label: App.core.deviceLabel(device)

    width: parent ? parent.width : 0
    spacing: Theme.spacing(2)

    Rectangle { width: parent.width; height: Theme.line; color: Theme.border }

    Item {
        visible: !row.renaming
        width: parent.width
        // Beside the name if that leaves enough of it to be read.
        readonly property real needed: send.natural + receive.natural + Theme.spacing(2)
        readonly property bool below: width - needed - Theme.spacing(2) < Theme.u(110)
        readonly property real each: below ? (width - Theme.spacing(2)) / 2 : 0
        height: below ? name.height + Theme.spacing(1) + send.height : Math.max(name.height, send.height)

        Item {
            id: name
            readonly property string text: row.label
            signal clicked()
            onClicked: row.toggled()
            width: parent.below ? parent.width : parent.width - parent.needed - Theme.spacing(2)
            height: Theme.u(44)
            Glyph {
                id: arrow
                width: Theme.u(18)
                anchors.verticalCenter: parent.verticalCenter
                name: row.opened ? "down" : "more"
                color: Theme.textMuted
            }
            Label {
                anchors { left: arrow.right; leftMargin: Theme.spacing(1); right: parent.right; verticalCenter: parent.verticalCenter }
                text: row.label
                font.weight: Font.DemiBold
                wrapMode: Text.NoWrap
                elide: Text.ElideRight
            }
            MouseArea { anchors.fill: parent; onClicked: parent.clicked() }
        }
        PushButton {
            id: send
            compact: true
            x: parent.below ? 0 : parent.width - parent.needed
            y: parent.height - height - (parent.below ? 0 : (parent.height - height) / 2)
            width: parent.each || natural
            text: App.t("devices.send")
            onClicked: App.open("Browse", { device: row.device })
        }
        PushButton {
            id: receive
            compact: true
            ghost: true
            anchors.right: parent.right
            y: send.y
            width: parent.each || natural
            text: App.t("devices.receive")
            onClicked: App.open("Receive", { device: row.device })
        }
    }

    Flow {
        visible: row.opened && !row.renaming
        width: parent.width
        spacing: Theme.spacing(2)
        // Two to a line; the odd one out takes a whole one.
        readonly property real half: (width - spacing) / 2
        // If it cannot run - the server, an old pairing - its page says why.
        PushButton {
            visible: App.chatOn
            compact: true
            ghost: true
            width: parent.half
            text: App.t("chat.open")
            onClicked: App.open("Chat", { device: row.device })
        }
        PushButton {
            compact: true
            ghost: true
            width: App.chatOn ? parent.half : parent.width
            text: App.t("devices.sendText")
            onClicked: App.open("Compose", { device: row.device })
        }
        PushButton {
            compact: true
            ghost: true
            width: parent.half
            text: App.t("devices.rename")
            onClicked: row.renameAsked()
        }
        PushButton {
            compact: true
            ghost: true
            danger: true
            width: parent.half
            text: App.t("devices.remove")
            onClicked: App.asking = {
                title: row.label,
                body: App.t("devices.removeConfirm"),
                yes: App.t("devices.remove"),
                run: App.core.unpair.bind(null, row.device.id)
            }
        }
    }

    Field {
        id: field
        visible: row.renaming
        placeholder: row.device.name
        onVisibleChanged: if (visible) begin()
        Component.onCompleted: if (visible) begin()
        onAccepted: row.renamed(text)
        function begin() {
            text = row.device.label || "";
            input.forceActiveFocus();
        }
    }
    Label {
        visible: row.renaming
        width: parent.width
        muted: true
        font.pixelSize: Theme.fontSmall
        text: App.t("devices.renameHint", { name: row.device.name })
    }
    Row {
        visible: row.renaming
        width: parent.width
        spacing: Theme.spacing(2)
        PushButton {
            width: (parent.width - parent.spacing) / 2
            text: App.t("common.save")
            onClicked: row.renamed(field.text)
        }
        PushButton {
            width: (parent.width - parent.spacing) / 2
            ghost: true
            text: App.t("common.cancel")
            onClicked: row.renameLeft()
        }
    }
}
