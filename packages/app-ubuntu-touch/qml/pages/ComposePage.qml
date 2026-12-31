import QtQuick 2.12
import "../ui"

// Write a message. No code is asked for before there is something to send.
Page {
    id: page
    title: device ? App.t("touch.sendTo", { name: App.core.deviceLabel(device) }) : App.t("text.title")
    // A paired device, or nothing for a code.
    property var device: null
    readonly property bool ready: box.whole.trim() !== ""

    Card {
        title: App.t("text.compose")
        TextBox {
            id: box
            placeholder: App.t("text.placeholder")
            Component.onCompleted: input.forceActiveFocus()
        }
        PushButton {
            enabled: page.ready
            text: App.t("text.sendButton")
            onClicked: App.open("Send", { what: { text: box.text }, device: page.device })
        }
        Label { visible: !page.ready; width: parent.width; muted: true; text: App.t("text.empty") }
    }
}
