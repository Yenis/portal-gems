import QtQuick 2.12
import "../ui"

// Pairing with another device: js/joining.ts does it, this shows how it goes.
Page {
    id: page
    title: App.t("pair.title")

    property var job: null
    property var now: ({ phase: "menu", code: "", invitation: "", peer: null, label: "", earlier: null })
    property bool copied: false

    readonly property bool going: ["hosting", "showing", "working"].indexOf(now.phase) >= 0
    // The name it was just given, or the one it calls itself.
    readonly property string peerName: now.peer ? now.label.trim() || now.peer.name : ""

    Component.onCompleted: job = new App.core.Joining(App.t, function(state) { page.now = state; })
    Component.onDestruction: job.leave()
    Busy { on: page.going }

    function copy(text) {
        host.copy(text);
        copied = true;
        uncopied.restart();
    }
    Timer { id: uncopied; interval: 1500; onTriggered: page.copied = false }

    Card {
        visible: page.now.phase === "menu"
        PushButton { text: App.t("pair.showButton"); onClicked: page.job.show() }
    }
    Card {
        visible: page.now.phase === "menu"
        Label { width: parent.width; muted: true; text: App.t("pair.codeSectionHint") }
        PushButton { ghost: true; text: App.t("pair.codeButton"); onClicked: page.job.host() }
        Field {
            id: entry
            exact: true
            pasteable: true
            placeholder: App.t("pair.entryPlaceholder")
            onAccepted: if (join.enabled) join.clicked()
        }
        PushButton {
            id: join
            ghost: true
            enabled: App.core.classifyPairingInput(entry.text) !== null
            text: App.t("pair.entryButton")
            onClicked: page.job.join(entry.text)
        }
    }

    Card {
        visible: page.now.phase === "hosting"
        Label { visible: page.now.code === ""; muted: true; text: App.t("receive.connecting") }
        Label { visible: page.now.code !== ""; width: parent.width; muted: true; text: App.t("pair.codeHint") }
        CodeBox { visible: page.now.code !== ""; code: page.now.code }
        PushButton {
            visible: page.now.code !== ""
            text: App.t(page.copied ? "send.codeCopied" : "send.copyCode")
            onClicked: page.copy(page.now.code)
        }
        Label { visible: page.now.code !== ""; width: parent.width; muted: true; text: App.t("pair.hostWaiting") }
    }

    Card {
        visible: page.now.phase === "showing"
        Label { width: parent.width; muted: true; text: App.t("pair.showHint") }
        QrCode {
            anchors.horizontalCenter: parent.horizontalCenter
            width: Math.min(parent.width, Theme.u(280))
            text: page.now.invitation
        }
        PushButton {
            text: App.t(page.copied ? "pair.copied" : "pair.copyPayload")
            onClicked: page.copy(page.now.invitation)
        }
        Label { width: parent.width; muted: true; text: App.t("pair.waiting") }
    }

    Card {
        visible: page.now.phase === "working"
        Label { width: parent.width; muted: true; text: App.t("pair.waiting") }
    }

    Card {
        visible: page.now.phase === "done"
        title: App.t("pair.success", { name: page.peerName })
        Label { width: parent.width; muted: true; text: App.t("pair.successHint") }
        Label { width: parent.width; muted: true; text: App.t("pair.renamePrompt") }
        Field {
            id: label
            placeholder: page.now.peer ? page.now.peer.name : ""
            onEdited: page.job.rename(text)
            Connections {
                target: page
                // The earlier pairing can bring a name along.
                function onNowChanged() { if (label.text !== page.now.label) label.text = page.now.label; }
            }
        }
    }
    Card {
        visible: page.now.phase === "done" && page.now.earlier !== null
        Label {
            width: parent.width
            muted: true
            text: page.now.earlier ? App.t("pair.sameName", { name: App.core.deviceLabel(page.now.earlier) }) : ""
        }
        PushButton { ghost: true; text: App.t("pair.sameNameReplace"); onClicked: page.job.replaceEarlier() }
        PushButton { ghost: true; text: App.t("pair.sameNameKeep"); onClicked: page.job.keepBoth() }
    }
    Card {
        visible: page.now.phase === "done"
        Label { width: parent.width; muted: true; text: App.t("pair.firstHint") }
        PushButton {
            text: App.t("pair.sendFirst", { name: page.peerName })
            onClicked: page.job.stored().then(function(device) { App.open("Browse", { device: device }); })
        }
        PushButton {
            ghost: true
            text: App.t("pair.receiveFirst", { name: page.peerName })
            onClicked: page.job.stored().then(function(device) { App.open("Receive", { device: device }); })
        }
    }

    Card {
        visible: page.now.phase === "error"
        title: App.t("errors.title")
        Label { width: parent.width; color: Theme.danger; text: page.now.error || "" }
    }

    PushButton {
        visible: page.going
        ghost: true
        danger: true
        text: App.t("common.cancel")
        onClicked: App.back()
    }
    PushButton {
        visible: page.now.phase === "error"
        text: App.t("common.retry")
        onClicked: page.now = Object.assign({}, page.now, { phase: "menu" })
    }
    PushButton {
        visible: page.now.phase === "error" && page.now.serverError === true
        ghost: true
        text: App.t("settings.server.change")
        onClicked: App.open("Settings", { section: "server" })
    }
    PushButton {
        visible: page.now.phase === "done" || page.now.phase === "error"
        ghost: true
        text: App.t("common.done")
        onClicked: App.home()
    }
}
