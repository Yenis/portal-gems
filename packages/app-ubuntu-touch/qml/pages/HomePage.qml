import QtQuick 2.12
import "../ui"

/*
 * The Android app's home. What does nothing yet is dimmed: sending and
 * receiving come with step 4 of docs/UBUNTU-TOUCH-HANDOFF.md, section 7,
 * pairing with step 5, the pages to read with step 8.
 */
Page {
    first: true
    title: App.t("app.name")

    Label { width: parent.width; muted: true; text: App.t("home.tagline") }

    Card {
        title: App.t("home.devicesTitle")
        Label { width: parent.width; muted: true; text: App.t("home.devicesEmpty") }
        PushButton { ghost: true; enabled: false; text: App.t("home.pairNew") }
    }

    Card {
        title: App.t("home.sendTitle")
        Label { width: parent.width; muted: true; text: App.t("home.sendHint") }
        PushButton { enabled: false; text: App.t("home.sendFilesButton") }
        PushButton { ghost: true; enabled: false; text: App.t("home.sendFolderButton") }
        PushButton { ghost: true; enabled: false; text: App.t("home.sendTextButton") }
    }

    Card {
        title: App.t("home.receiveTitle")
        Label { width: parent.width; muted: true; text: App.t("home.receiveHint") }
        Field { exact: true; placeholder: App.t("home.receivePlaceholder") }
        // A code only connects when both sides meet on the same server.
        Label {
            width: parent.width
            muted: true
            text: App.t("home.receiveServer", { server: App.t("settings.server." + App.serverName) })
        }
        PushButton { enabled: false; text: App.t("home.receiveButton") }
    }

    Card {
        title: App.t("home.moreTitle")
        PushButton { ghost: true; enabled: false; text: App.t("home.explainLink") }
        PushButton { ghost: true; enabled: false; text: App.t("home.guideLink") }
        PushButton { ghost: true; text: App.t("home.settingsLink"); onClicked: App.open("Settings") }
        PushButton { ghost: true; enabled: false; text: App.t("home.aboutLink") }
    }
}
