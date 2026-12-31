import QtQuick 2.12
import "../ui"

/*
 * The Android app's home. What does nothing yet is dimmed: pairing comes with
 * step 5 of docs/UBUNTU-TOUCH-HANDOFF.md, section 7, the pages to read with
 * step 8.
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
        PushButton { text: App.t("touch.chooseButton"); onClicked: App.open("Browse") }
        PushButton { ghost: true; text: App.t("home.sendTextButton"); onClicked: App.open("Compose") }
    }

    Card {
        title: App.t("home.receiveTitle")
        Label { width: parent.width; muted: true; text: App.t("home.receiveHint") }
        Field {
            id: code
            exact: true
            pasteable: true
            placeholder: App.t("home.receivePlaceholder")
            onEdited: App.typedCode = text
            onAccepted: receive.go()
            Connections {
                target: App
                function onTypedCodeChanged() { if (code.text !== App.typedCode) code.text = App.typedCode; }
            }
        }
        // A code only connects when both sides meet on the same server.
        Label {
            width: parent.width
            muted: true
            text: App.t("home.receiveServer", { server: App.t("settings.server." + App.serverName) })
        }
        PushButton {
            id: receive
            // "7-crossover-clockwork"
            enabled: /^\d+(-[a-zA-Z0-9]+)+$/.test(App.typedCode.trim())
            text: App.t("home.receiveButton")
            onClicked: go()
            function go() { if (enabled) App.open("Receive", { code: App.typedCode.trim() }); }
        }
    }

    Card {
        title: App.t("home.moreTitle")
        PushButton { ghost: true; enabled: false; text: App.t("home.explainLink") }
        PushButton { ghost: true; enabled: false; text: App.t("home.guideLink") }
        PushButton { ghost: true; text: App.t("home.settingsLink"); onClicked: App.open("Settings") }
        PushButton { ghost: true; enabled: false; text: App.t("home.aboutLink") }
    }
}
