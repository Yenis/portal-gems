import QtQuick 2.12
import "../ui"

// The license notice the GPL asks for, where the source is, and what the app
// is built on. The address is there to be copied: nothing here opens a link.
Page {
    title: App.t("about.title")

    Label { width: parent.width; muted: true; text: App.t("about.version", { version: Qt.application.version }) }
    Card {
        title: App.t("about.licenseTitle")
        Label { width: parent.width; muted: true; text: App.t("about.licenseBody") }
    }
    Card {
        title: App.t("about.sourceTitle")
        Label { width: parent.width; muted: true; text: App.t("about.sourceBody") }
        TextBox {
            readOnly: true
            minimum: 0
            input.font { family: Theme.mono; pixelSize: Theme.fontSmall }
            text: App.core.SOURCE_URL
        }
    }
    Card {
        title: App.t("about.privacyTitle")
        Label { width: parent.width; muted: true; text: App.t("about.privacyBody") }
    }
    Card {
        title: App.t("about.termsTitle")
        Label { width: parent.width; muted: true; text: App.t("about.termsBody") }
    }
    Card {
        title: App.t("about.componentsTitle")
        Label { width: parent.width; muted: true; text: App.t("about.componentsBody") }
        Label {
            width: parent.width
            muted: true
            font { family: Theme.mono; pixelSize: Theme.fontSmall }
            text: App.core.COMPONENTS.touch.map(App.core.componentLine).join("\n")
        }
    }
    PushButton { text: App.t("common.done"); onClicked: App.back() }
}
