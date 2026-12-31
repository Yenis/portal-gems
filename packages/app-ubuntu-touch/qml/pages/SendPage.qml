import QtQuick 2.12
import "../ui"

// A send with a code: js/sending.ts does it, this shows how it goes.
Page {
    id: page
    title: App.t("send.title")

    // {text}, or {items} as the browser picked them.
    property var what
    property var job: null
    property var now: ({ phase: "starting", summary: "" })
    property bool copied: false

    readonly property bool going: ["starting", "preparing", "waiting", "transferring"].indexOf(now.phase) >= 0
    locked: now.phase === "transferring"

    Component.onCompleted: {
        job = new App.core.Sending(what, App.t, function(state) { page.now = state; });
        job.start();
    }
    Component.onDestruction: job.leave()
    Busy { id: busy; on: page.going }

    Label { width: parent.width; muted: true; text: page.now.summary }
    Route { kind: "send"; direct: page.now.direct }

    Card {
        Label { visible: page.now.phase === "starting"; muted: true; text: App.t("receive.connecting") }

        Label {
            visible: page.now.phase === "preparing"
            width: parent.width
            muted: true
            text: App.t(page.what.items && page.what.items.length > 1 ? "files.preparing" : "send.preparingFolder")
        }
        ProgressBar {
            visible: page.now.phase === "preparing" && page.now.packed !== null
            percent: page.now.packed || 0
        }

        Label {
            visible: page.now.phase === "waiting"
            width: parent.width
            text: App.t("send.waitingForReceiver")
            font { pixelSize: Theme.fontSubtitle; weight: Font.DemiBold }
        }
        Rectangle {
            visible: page.now.phase === "waiting"
            width: parent.width
            height: code.height + 2 * Theme.spacing(4)
            radius: Theme.radius
            color: Theme.codeBg
            Label {
                id: code
                anchors.centerIn: parent
                width: parent.width - 2 * Theme.spacing(3)
                horizontalAlignment: Text.AlignHCenter
                text: page.now.code || ""
                font { family: Theme.mono; pixelSize: Theme.fontCode; weight: Font.Bold }
            }
        }
        PushButton {
            visible: page.now.phase === "waiting"
            text: App.t(page.copied ? "send.codeCopied" : "send.copyCode")
            onClicked: {
                host.copy(page.now.code);
                page.copied = true;
                uncopied.restart();
            }
            Timer { id: uncopied; interval: 1500; onTriggered: page.copied = false }
        }
        Label {
            visible: page.now.phase === "waiting" && App.background !== null && !App.runsOn
            width: parent.width
            muted: true
            font.pixelSize: Theme.fontSmall
            text: App.t("touch.runHint")
        }

        Label {
            visible: page.now.phase === "transferring" || page.now.phase === "done"
            width: parent.width
            text: page.now.title || ""
            font { pixelSize: Theme.fontSubtitle; weight: Font.DemiBold }
        }
        ProgressBar { visible: page.now.phase === "transferring"; percent: page.now.percent || 0 }
        Label {
            visible: page.now.phase === "done"
            width: parent.width
            color: Theme.success
            text: page.now.summary
        }
        Label {
            visible: page.now.skippedLinks > 0
            width: parent.width
            muted: true
            font.pixelSize: Theme.fontSmall
            text: App.t("send.linksSkipped", { n: page.now.skippedLinks })
        }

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
        visible: page.now.phase === "error" || page.now.phase === "cancelled"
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
        visible: !page.going
        ghost: page.now.phase !== "done"
        text: App.t("common.done")
        onClicked: App.home()
    }
}
