import QtQuick 2.12
import "../ui"

// A receive with a code or from a paired device: js/receiving.ts does it, this shows how it goes.
Page {
    id: page
    title: App.t("receive.title")

    // One of the two.
    property string code: ""
    property var device: null
    readonly property string from: device ? App.core.deviceLabel(device) : code
    property var job: null
    property var now: ({ phase: "connecting" })
    property bool copied: false

    readonly property bool asking: now.phase === "confirm" || now.phase === "conflict"
    readonly property bool going: now.phase === "connecting" || now.phase === "transferring"
    locked: now.phase === "transferring"

    onNowChanged: {
        // A code is good for one meeting. Until then it stays in its field.
        if (!device && (asking || now.phase === "message"))
            App.typedCode = "";
    }

    Component.onCompleted: {
        job = new App.core.Receiving(device ? { device: device } : { code: code }, files, App.t, function(state) { page.now = state; });
        job.start();
    }
    Component.onDestruction: job.leave()
    Busy { id: busy; on: page.going || page.asking }

    Label { width: parent.width; muted: true; text: page.from }
    Route { kind: "receive"; direct: page.now.direct }

    Card {
        Label {
            visible: page.now.phase === "connecting"
            width: parent.width
            muted: true
            text: page.device ? App.t("paired.receiveWaiting", { name: page.from }) : App.t("receive.connecting")
        }

        Label {
            visible: page.now.phase === "message"
            width: parent.width
            text: App.t("text.received")
            font { pixelSize: Theme.fontSubtitle; weight: Font.DemiBold }
        }
        TextBox {
            visible: page.now.phase === "message"
            readOnly: true
            minimum: 0
            maximum: Theme.u(400)
            text: page.now.message || ""
        }
        PushButton {
            visible: page.now.phase === "message"
            text: App.t(page.copied ? "text.copied" : "text.copy")
            onClicked: {
                host.copy(page.now.message);
                page.copied = true;
                uncopied.restart();
            }
            Timer { id: uncopied; interval: 1500; onTriggered: page.copied = false }
        }

        Label {
            visible: (page.asking || page.now.phase === "transferring" || page.now.phase === "done") && text !== ""
            width: parent.width
            text: page.now.title || ""
            font { pixelSize: Theme.fontSubtitle; weight: Font.DemiBold }
        }
        Label {
            visible: page.asking || page.now.phase === "done"
            width: parent.width
            color: page.asking ? Theme.text : page.now.partly ? Theme.danger : Theme.success
            text: page.now.detail || ""
        }
        ProgressBar { visible: page.now.phase === "transferring"; percent: page.now.percent || 0 }
        Label {
            visible: (page.asking || page.now.phase === "done") && text !== ""
            width: parent.width
            muted: true
            text: page.now.note || ""
        }

        PushButton { visible: page.now.phase === "confirm"; text: App.t("common.accept"); onClicked: page.job.accept() }
        PushButton { visible: page.now.phase === "conflict"; text: App.t("receive.keepBoth"); onClicked: page.job.take(false) }
        PushButton {
            visible: page.now.phase === "conflict"
            ghost: true
            danger: true
            text: App.t("receive.overwrite")
            onClicked: page.job.take(true)
        }
        PushButton {
            visible: page.asking
            ghost: true
            danger: page.now.phase === "confirm"
            text: App.t("common.decline")
            onClicked: page.job.decline()
        }

        Label { visible: page.now.phase === "declined"; width: parent.width; muted: true; text: App.t("receive.declined") }
        Label {
            visible: page.now.phase === "error"
            width: parent.width
            text: App.t("errors.title")
            font { pixelSize: Theme.fontSubtitle; weight: Font.DemiBold }
        }
        Label {
            visible: page.now.phase === "error"
            width: parent.width
            color: Theme.danger
            text: page.now.error || ""
        }
        Label {
            visible: page.now.phase === "error" && page.now.pairAgain === true
            width: parent.width
            muted: true
            text: App.t("paired.pairAgainHint", { name: page.from })
        }
        Label { visible: page.now.phase === "cancelled"; muted: true; text: App.t("errors.cancelled") }
    }

    PushButton {
        visible: page.going
        ghost: true
        danger: true
        text: App.t("common.cancel")
        onClicked: page.job.cancel()
    }
    PushButton {
        visible: page.now.phase === "error" && page.now.again === true
        text: App.t("common.retry")
        onClicked: page.job.start()
    }
    PushButton {
        visible: page.now.phase === "error" && page.now.serverError === true
        ghost: true
        text: App.t("settings.server.change")
        onClicked: App.open("Settings", { section: "server" })
    }
    PushButton {
        visible: !page.going && !page.asking
        ghost: page.now.phase === "error" && page.now.again === true
        text: App.t("common.done")
        onClicked: App.home()
    }
}
