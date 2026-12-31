import QtQuick 2.12
import "../ui"

/*
 * The Android app's settings, without the notifications this app does not
 * have.
 */
Page {
    id: page
    title: App.t("settings.title")

    // "server" or "chat" scrolls there, and "chat" also opens what is said
    // before it is switched on.
    property string section: ""
    onHeightChanged: _toSection()
    Component.onCompleted: {
        chatCard.warning = section === "chat";
        _toSection();
    }
    function _toSection() {
        // Once, when the page has its size.
        if (section === "" || height <= 0)
            return;
        var card = section === "chat" ? chatCard : serverCard;
        section = "";
        Qt.callLater(function() { page.show(card, Theme.spacing(3)); });
    }

    Card {
        title: App.t("settings.language")
        ChoiceRow {
            glyph: "down"
            text: App.core.LANGUAGES.filter(function(l) { return l.id === App.language; })[0].name
            onClicked: App.choosing = {
                options: App.core.LANGUAGES, chosen: App.language, run: App.chooseLanguage
            }
        }
    }

    Card {
        title: App.t("settings.theme")
        Label {
            width: parent.width
            muted: true
            font.pixelSize: Theme.fontSmall
            text: App.t("settings.currentTheme") + ": " + App.t("settings.themes." + Theme.name)
        }
        Row {
            id: swatches
            width: parent.width
            spacing: (width - Theme.names.length * Theme.u(44)) / (Theme.names.length - 1)
            Repeater {
                model: Theme.names
                Rectangle {
                    width: Theme.u(44)
                    height: width
                    radius: width / 2
                    color: "transparent"
                    border { width: Theme.u(2); color: Theme.name === modelData ? Theme.text : "transparent" }
                    Rectangle {
                        anchors.centerIn: parent
                        width: Theme.u(30)
                        height: width
                        radius: width / 2
                        color: Theme.swatch(modelData)
                    }
                    MouseArea { anchors.fill: parent; onClicked: Theme.choose(modelData) }
                }
            }
        }
    }

    Card {
        id: nameCard
        title: App.t("settings.deviceName.title")
        readonly property string own: App.core.defaultDeviceName()
        Label {
            width: parent.width
            muted: true
            font.pixelSize: Theme.fontSmall
            text: App.t("settings.deviceName.hint")
        }
        Field {
            id: nameField
            placeholder: nameCard.own
            // As it is typed. What is stored is cleaned of what a name cannot
            // have, and the field shows that once it is left.
            onEdited: App.core.chooseDeviceName(text)
            onDone: text = App.core.chosenDeviceName()
            Component.onCompleted: done()
        }
        Label {
            width: parent.width
            visible: !resetName.visible
            muted: true
            font.pixelSize: Theme.fontSmall
            text: App.t("settings.deviceName.defaultLabel", { name: nameCard.own })
        }
        PushButton {
            id: resetName
            visible: nameField.text.trim() !== ""
            ghost: true
            text: App.t("settings.deviceName.reset")
            onClicked: {
                nameField.text = "";
                App.core.chooseDeviceName("");
            }
        }
    }

    Card {
        id: downloads
        title: App.t("settings.downloads.title")
        property string folder: App.core.setting(App.core.DOWNLOAD_FOLDER)
        function choose(path) {
            // Downloads is where they go without a choice.
            folder = path === files.downloads ? "" : path;
            App.core.changeSetting(App.core.DOWNLOAD_FOLDER, folder);
        }
        Label {
            width: parent.width
            muted: true
            font.pixelSize: Theme.fontSmall
            text: App.t("settings.downloads.hint")
        }
        Label {
            width: parent.width
            wrapMode: Text.WrapAnywhere
            text: downloads.folder.replace(files.home + "/", "") || App.t("settings.downloads.defaultLabel")
        }
        PushButton {
            text: App.t("settings.downloads.choose")
            onClicked: App.open("Browse", { saving: true, chosen: downloads.choose })
        }
        PushButton {
            visible: downloads.folder !== ""
            ghost: true
            text: App.t("settings.downloads.reset")
            onClicked: downloads.choose("")
        }
    }

    Card {
        // Only where the system has such a list.
        visible: App.background !== null
        title: App.t("touch.runTitle")
        Label {
            width: parent.width
            muted: true
            font.pixelSize: Theme.fontSmall
            text: App.t(App.runsOn ? "touch.runOn" : "touch.runOff")
        }
        ChoiceRow {
            text: App.t("touch.runTitle")
            chosen: App.runsOn
            onClicked: App.background.setExempt(!App.runsOn)
        }
    }

    Card {
        id: chatCard
        title: App.t("settings.chat.title")
        property bool warning: false
        readonly property bool asked: warning && App.chatState === "off"
        Label {
            width: parent.width
            muted: true
            font.pixelSize: Theme.fontSmall
            text: App.t("settings.chat.hint")
        }
        Rectangle {
            visible: chatCard.asked
            width: parent.width
            height: before.height + 2 * before.x
            radius: Theme.radius
            color: Theme.codeBg
            border { width: Theme.line; color: Theme.primary }
            Column {
                id: before
                x: Theme.spacing(3)
                y: x
                width: parent.width - 2 * x
                spacing: Theme.spacing(3)
                Label { width: parent.width; font.weight: Font.Bold; text: App.t("settings.chat.before") }
                Repeater {
                    model: App.core.CHAT_WARNINGS
                    Column {
                        readonly property string key: "settings.chat.warnings." + modelData
                        width: parent.width
                        Label {
                            width: parent.width
                            font { pixelSize: Theme.fontSmall; weight: Font.Bold }
                            text: App.t(parent.key + ".title")
                        }
                        Label {
                            width: parent.width
                            font.pixelSize: Theme.fontSmall
                            lineHeight: 1.25
                            text: App.t(parent.key + ".body")
                        }
                    }
                }
                PushButton {
                    text: App.t("settings.chat.enable")
                    onClicked: {
                        chatCard.warning = false;
                        App.switchChat(true);
                    }
                }
                PushButton { ghost: true; text: App.t("explainChat.title"); onClicked: App.open("Explain", { about: "explainChat" }) }
                PushButton { ghost: true; text: App.t("common.cancel"); onClicked: chatCard.warning = false }
            }
        }
        ChoiceRow {
            visible: !chatCard.asked
            enabled: App.chatState !== "public-server"
            text: App.t("settings.chat.title")
            hint: App.t("settings.chat." + (App.chatState === "public-server" ? "unavailable" : App.chatState))
            chosen: App.chatState === "on"
            onClicked: {
                if (App.chatState === "on")
                    App.switchChat(false);
                else
                    chatCard.warning = true;
            }
        }
        Label {
            visible: App.chatState === "public-server"
            width: parent.width
            muted: true
            font.pixelSize: Theme.fontSmall
            text: App.t("settings.chat.publicServer")
        }
        PushButton {
            visible: App.chatState !== "off"
            ghost: true
            text: App.t("explainChat.title")
            onClicked: App.open("Explain", { about: "explainChat" })
        }
    }

    Card {
        id: serverCard
        title: App.t("settings.server.title")
        // Explained when the page is seen first, and on asking.
        property bool explained: App.core.setting("pg-server-help-seen") === ""
        corner: Item {
            width: Theme.u(24)
            height: width
            Glyph { name: "info"; color: Theme.primary; weight: 2 }
            MouseArea {
                anchors { fill: parent; margins: -Theme.u(10) }
                onClicked: serverCard.explained = true
            }
        }

        Label {
            width: parent.width
            muted: true
            font.pixelSize: Theme.fontSmall
            text: App.t("settings.server.hint")
        }
        Rectangle {
            visible: serverCard.explained
            width: parent.width
            height: help.height + 2 * help.x
            radius: Theme.radius
            color: Theme.codeBg
            border { width: Theme.line; color: Theme.primary }
            Column {
                id: help
                x: Theme.spacing(3)
                y: x
                width: parent.width - 2 * x
                spacing: Theme.spacing(2)
                Label { width: parent.width; font.weight: Font.Bold; text: App.t("explain.choosingTitle") }
                Label {
                    width: parent.width
                    font.pixelSize: Theme.fontSmall
                    lineHeight: 1.25
                    text: App.t("explain.choosingBody")
                }
                Label {
                    anchors.right: parent.right
                    padding: Theme.spacing(2)
                    color: Theme.primary
                    font.weight: Font.Bold
                    text: App.t("common.gotIt")
                    MouseArea {
                        anchors.fill: parent
                        onClicked: {
                            serverCard.explained = false;
                            App.core.changeSetting("pg-server-help-seen", "1");
                        }
                    }
                }
            }
        }
        Repeater {
            model: App.core.availableServerChoices()
            ChoiceRow {
                readonly property string key: "settings.server." + App.core.SERVER_CHOICE_KEYS[modelData]
                text: App.t(key)
                hint: App.t(key + "Hint")
                chosen: App.server.choice === modelData
                onClicked: App.changeServer({ choice: modelData })
            }
        }
        Column {
            id: custom
            visible: App.server.choice === "custom"
            width: parent.width
            spacing: Theme.spacing(2)

            Label {
                width: parent.width
                muted: true
                font.pixelSize: Theme.fontSmall
                text: App.t("settings.server.leaveBlankHint")
            }
            Label {
                width: parent.width
                muted: true
                font.pixelSize: Theme.fontSmall
                text: App.t("settings.server.rendezvousLabel")
            }
            Field {
                exact: true
                pasteable: true
                placeholder: "wss://relay.example/v1"
                onEdited: App.changeServer({ customRendezvousUrl: text })
                Component.onCompleted: text = App.server.customRendezvousUrl || ""
            }
            Label {
                width: parent.width
                muted: true
                font.pixelSize: Theme.fontSmall
                text: App.t("settings.server.transitLabel")
            }
            Field {
                exact: true
                pasteable: true
                placeholder: "tcp://transit.example:4001"
                onEdited: App.changeServer({ customTransitUrl: text })
                Component.onCompleted: text = App.server.customTransitUrl || ""
            }
            Label {
                width: parent.width
                visible: !App.core.isCustomServerUsable(App.server)
                color: Theme.danger
                font.pixelSize: Theme.fontSmall
                text: App.t("settings.server.invalidUrl")
            }
        }
    }

    PushButton { text: App.t("common.done"); onClicked: App.back() }
}
