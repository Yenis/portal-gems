import QtQuick 2.12
import "../ui"

/*
 * Where something shared by another app should go: one of the paired devices,
 * or anyone with a code. Nothing is sent before that is chosen.
 */
Page {
    id: page
    title: App.t("shareTarget.title")

    // As the send page takes it, or null for something that cannot be sent.
    property var what: null
    // Called when what was shared is not needed any more: this page stays
    // below the one that sends it, which may have to try again.
    property var done: null

    readonly property bool written: what !== null && what.text !== undefined
    readonly property string name: !what || written ? ""
        : what.items.length === 1 ? what.items[0].name
        : App.core.itemsText(App.t, App.core.countBundle(what.items.map(function(item) {
            return { isFolder: item.folder };
        })))

    function send(device) { App.open("Send", { what: what, device: device }); }

    // The field that was typed in is on another page now.
    Component.onCompleted: forceActiveFocus()
    Component.onDestruction: if (done) done()

    Card {
        visible: page.what === null
        Label { width: parent.width; color: Theme.danger; text: App.t("errors.pickFailed") }
        PushButton { text: App.t("common.done"); onClicked: App.home() }
    }
    Card {
        visible: page.what !== null
        Label {
            visible: !page.written
            width: parent.width
            wrapMode: Text.WrapAtWordBoundaryOrAnywhere
            text: App.t("shareTarget.hint", { name: page.name })
        }
        TextBox {
            visible: page.written
            readOnly: true
            minimum: 0
            maximum: Theme.u(160)
            text: page.written ? page.what.text : ""
        }
        Repeater {
            model: App.devices
            PushButton {
                text: App.core.deviceLabel(modelData)
                onClicked: page.send(modelData)
            }
        }
        Label {
            visible: App.devicesTrouble !== ""
            width: parent.width
            color: Theme.danger
            text: App.t("touch.devicesUnreadable", { reason: App.devicesTrouble })
        }
        PushButton { ghost: true; text: App.t("shareTarget.oneTimeCode"); onClicked: page.send(null) }
    }
}
