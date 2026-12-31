import QtQuick 2.12
import "../ui"

// How chat works, in the words of the other apps.
Page {
    title: App.t("explainChat.title")

    Label { width: parent.width; muted: true; text: App.t("explainChat.intro") }
    Repeater {
        model: App.core.CHAT_EXPLAINED
        Card {
            title: App.t("explainChat." + modelData + "Title")
            Label { width: parent.width; muted: true; text: App.t("explainChat." + modelData + "Body") }
        }
    }
    PushButton { text: App.t("common.done"); onClicked: App.back() }
}
