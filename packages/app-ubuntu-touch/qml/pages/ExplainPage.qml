import QtQuick 2.12
import "../ui"

// The pages to read, in the words of the other apps: how transfers work, how
// chat does, and the guide to all there is.
Page {
    id: page
    title: App.t(about + ".title")

    // "explain", "explainChat" or "guide": where its texts are.
    property string about: "explain"

    readonly property var sections: ({
        explain: ["codes", "e2e", "direct", "servers", "choosing", "pairing", "limits"],
        explainChat: App.core.CHAT_EXPLAINED,
        guide: ["send", "multi", "receive", "pair", "devices", "chat", "share", "settings", "server", "wormhole", "trouble"]
    })

    Label { width: parent.width; muted: true; text: App.t(page.about + ".intro") }
    Repeater {
        model: page.sections[page.about]
        Card {
            title: App.t(page.about + "." + modelData + "Title")
            Label { width: parent.width; muted: true; text: App.t(page.about + "." + modelData + "Body") }
        }
    }
    PushButton {
        visible: page.about === "explain"
        ghost: true
        text: App.t("explainChat.title")
        onClicked: App.open("Explain", { about: "explainChat" })
    }
    PushButton { text: App.t("common.done"); onClicked: App.back() }
}
