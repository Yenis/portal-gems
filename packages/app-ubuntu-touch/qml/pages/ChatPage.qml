import QtQuick 2.12
import "../ui"

/*
 * The chat with one paired device, or why there is none. What it shows and
 * does is `Chats` in packages/core; this draws it. Nothing here may write any
 * of it anywhere.
 */
Item {
    id: page

    property var device
    readonly property string name: App.core.deviceLabel(device)
    readonly property bool locked: false
    readonly property var view: body.item ? body.item.view : null
    // What the chat has to show: ChatView in packages/core/src/chats.ts.
    readonly property var now: body.item ? body.item.now : null

    Loader {
        id: body
        anchors.fill: parent
        sourceComponent: App.chatState === "on" && App.core.canChat(page.device) ? talk : explained
    }

    Component {
        id: explained
        Page {
            readonly property var view: null
            readonly property var now: null
            title: page.name
            Card {
                Label {
                    width: parent.width
                    muted: true
                    text: App.t(App.chatState === "public-server" ? "settings.chat.publicServer"
                        : App.chatState === "off" ? "chat.off" : "chat.oldPairing")
                }
                PushButton {
                    visible: App.chatState !== "on"
                    text: App.t("chat.openSettings")
                    onClicked: App.open("Settings", { section: App.chatState === "off" ? "chat" : "server" })
                }
            }
        }
    }

    Component {
        id: talk
        FocusScope {
            id: chat

            property var now: App.core.chats.view(page.device.id)
            property alias view: list
            // The chat, looking for messages from here until the page is left.
            property var kept: null
            property var unsubscribe: null
            readonly property string typed: box.whole
            readonly property var checked: App.core.checkTyped(typed, page.device)
            readonly property int length: App.core.chatLength(App.core.cleanChatText(typed).trim())
            readonly property int most: App.core.CHAT_MAX_CHARS
            // Little is left of a phone on its side with the keyboard shown.
            readonly property bool tight: height < Theme.u(330)

            Component.onCompleted: {
                box.text = now.draft;
                kept = App.core.keptChat(page.device, function() { return App.runsOn; });
                unsubscribe = App.core.chats.subscribe(show);
                kept.shown();
                show();
            }
            Component.onDestruction: {
                unsubscribe();
                kept.end();
            }
            Connections {
                target: App
                function onAwayChanged() {
                    if (App.away)
                        chat.kept.hidden();
                    else
                        chat.kept.shown();
                }
            }

            function show() {
                var before = now;
                now = App.core.chats.view(page.device.id);
                if (box.text !== now.draft)
                    box.text = now.draft;
                if (rows.count === 0 || now.conversation !== before.conversation)
                    fill(now.conversation.entries);
            }

            // The rows as they are now. One that did not change is not touched:
            // a chat can hold hundreds.
            property var filled: ({})
            function fill(entries) {
                var known = {};
                for (var i = 0; i < entries.length; i++) {
                    var entry = entries[i];
                    known[entry.id] = entry;
                    var at = i;
                    while (at < rows.count && rows.get(at).key !== entry.id)
                        at++;
                    if (at === rows.count)
                        rows.insert(i, App.core.chatRow(App.t, entry, page.name));
                    else {
                        // Those before it are gone, or come later.
                        if (at > i)
                            rows.move(at, i, 1);
                        if (filled[entry.id] !== entry)
                            rows.set(i, App.core.chatRow(App.t, entry, page.name));
                    }
                }
                if (rows.count > entries.length)
                    rows.remove(entries.length, rows.count - entries.length);
                filled = known;
            }

            function say() {
                // What the keyboard still holds back belongs to the text.
                Qt.inputMethod.commit();
                if (!kept.current || !checked.ok)
                    return;
                list.atEnd = true;
                kept.current.say(box.text);
            }
            function act(key, action) {
                if (!kept.current)
                    return;
                if (action === "retry") {
                    list.atEnd = true;
                    kept.current.retry(key);
                } else {
                    kept.current.cancel(key);
                }
            }

            function more() {
                var id = page.device.id;
                App.choosing = {
                    options: [{ id: "forget", name: App.t("chat.forget") }, { id: "remove", name: App.t("chat.remove") }],
                    chosen: "",
                    run: function(what) {
                        App.asking = what === "forget" ? {
                            title: page.name,
                            body: App.t("chat.forgetConfirm", { name: page.name }),
                            yes: App.t("chat.forgetNow"),
                            run: function() { App.core.chats.forget(id); }
                        } : {
                            title: page.name,
                            body: App.t("chat.removeConfirm"),
                            yes: App.t("devices.remove"),
                            run: function() { App.core.unpair(id).then(App.home, App.home); }
                        };
                    }
                };
            }

            function leaveField() {
                App.editing = null;
                chat.forceActiveFocus();
            }

            MouseArea { anchors.fill: parent; onClicked: chat.leaveField() }

            Column {
                id: top
                width: Math.min(parent.width - 2 * Theme.spacing(4), Theme.u(600))
                x: (parent.width - width) / 2
                y: chat.tight ? Theme.spacing(2) : Theme.spacing(5)
                spacing: Theme.spacing(2)

                Item {
                    width: parent.width
                    height: header.height
                    Header { id: header; width: parent.width - dots.width; title: page.name }
                    Item {
                        id: dots
                        readonly property string text: App.t("chat.more")
                        signal clicked()
                        onClicked: {
                            chat.leaveField();
                            chat.more();
                        }
                        anchors { right: parent.right; verticalCenter: parent.verticalCenter }
                        width: Theme.u(44)
                        height: width
                        Glyph { anchors.centerIn: parent; name: "dots"; weight: 4 }
                        MouseArea { anchors.fill: parent; onClicked: parent.clicked() }
                    }
                }
                Label {
                    visible: !chat.tight
                    width: parent.width
                    muted: true
                    font.pixelSize: Theme.fontSmall
                    text: App.t("chat.bothOpen")
                }
                Repeater {
                    model: [["outOfStep", "chat.pairAgain"], ["serverTrouble", "chat.serverTrouble"]]
                    Rectangle {
                        visible: chat.now[modelData[0]]
                        width: parent.width
                        height: notice.height + 2 * Theme.spacing(2)
                        radius: Theme.radius
                        color: "transparent"
                        border { width: Theme.line; color: Theme.danger }
                        Label {
                            id: notice
                            x: Theme.spacing(3)
                            y: Theme.spacing(2)
                            width: parent.width - 2 * x
                            color: Theme.danger
                            font.pixelSize: Theme.fontSmall
                            text: App.t(modelData[1])
                        }
                    }
                }
            }

            Rectangle {
                id: frame
                anchors {
                    left: top.left; right: top.right
                    top: top.bottom; topMargin: Theme.spacing(3)
                    bottom: writing.top; bottomMargin: Theme.spacing(3)
                }
                radius: Theme.radiusLarge
                color: Theme.surface
                border { width: Theme.line; color: Theme.border }

                ListView {
                    id: list
                    anchors { fill: parent; margins: Theme.line }
                    clip: true
                    boundsBehavior: Flickable.StopAtBounds
                    spacing: Theme.spacing(3)
                    model: ListModel { id: rows }

                    // The newest stays in view, unless one has scrolled up to
                    // read: then nothing moves until one comes back down.
                    property bool atEnd: true
                    onContentYChanged: {
                        if (moving)
                            atEnd = contentY + height > originY + contentHeight - Theme.u(40);
                    }
                    onMovementStarted: App.editing = null
                    onContentHeightChanged: Qt.callLater(toEnd)
                    onHeightChanged: Qt.callLater(toEnd)
                    onCountChanged: Qt.callLater(toEnd)
                    function toEnd() { if (atEnd && !moving) positionViewAtEnd(); }

                    header: Item {
                        width: list.width
                        height: older.visible ? older.height + 2 * Theme.spacing(3) : Theme.spacing(3)
                        Label {
                            id: older
                            visible: chat.now.conversation.droppedOlder
                            anchors.centerIn: parent
                            width: parent.width - 2 * Theme.spacing(3)
                            horizontalAlignment: Text.AlignHCenter
                            muted: true
                            font.pixelSize: Theme.fontSmall
                            text: App.t("chat.dropped", { max: App.core.CHAT_KEEPS })
                        }
                    }
                    footer: Item { width: 1; height: Theme.spacing(3) }
                    delegate: MessageRow {
                        x: Theme.spacing(3)
                        width: list.width - 2 * x
                        mine: model.mine
                        said: model.said
                        atMs: model.atMs
                        under: model.under
                        failed: model.failed
                        action: model.action
                        onActed: chat.act(model.key, model.action)
                        onLeft: chat.leaveField()
                    }
                    MouseArea { anchors.fill: parent; z: -1; onClicked: chat.leaveField() }
                }
                Label {
                    visible: rows.count === 0
                    anchors.centerIn: parent
                    muted: true
                    font.pixelSize: Theme.fontSmall
                    text: App.t("chat.empty")
                }
            }

            Item {
                id: writing
                anchors {
                    left: top.left; right: top.right
                    bottom: count.visible ? count.top : parent.bottom
                    bottomMargin: chat.tight || count.visible ? Theme.spacing(2) : Theme.spacing(4)
                }
                height: Math.max(box.height, send.height)

                TextBox {
                    id: box
                    anchors.bottom: parent.bottom
                    width: parent.width - send.width - Theme.spacing(2)
                    minimum: send.height
                    // About five lines, then it scrolls.
                    maximum: chat.tight ? Theme.u(70) : Theme.u(130)
                    placeholder: App.t("chat.placeholder")
                    // A keyboard remembers what is typed, to suggest it later.
                    input.inputMethodHints: Qt.ImhSensitiveData
                    onEdited: if (chat.kept) App.core.chats.setDraft(page.device.id, text)
                }
                PushButton {
                    id: send
                    anchors { right: parent.right; bottom: parent.bottom }
                    width: natural + Theme.spacing(2)
                    height: Theme.u(44)
                    compact: true
                    keepsTyping: true
                    enabled: chat.checked.ok
                    text: App.t("devices.send")
                    onClicked: chat.say()
                }
            }
            Item {
                id: count
                readonly property bool bytes: !chat.checked.ok && chat.checked.reason === "bytes"
                visible: chat.length >= chat.most - 50 || bytes
                anchors { left: top.left; right: top.right; bottom: parent.bottom; bottomMargin: Theme.spacing(3) }
                height: Math.max(tooLong.height, number.height)
                Label {
                    id: tooLong
                    width: parent.width - number.width - Theme.spacing(3)
                    color: Theme.danger
                    font.pixelSize: Theme.fontSmall
                    text: chat.checked.ok ? "" : count.bytes ? App.t("chat.tooLongFor", { name: page.name })
                        : App.t("chat.tooLong", { max: chat.most })
                }
                Label {
                    id: number
                    anchors.right: parent.right
                    font.pixelSize: Theme.fontSmall
                    color: chat.checked.ok ? Theme.textMuted : Theme.danger
                    text: chat.length + " / " + chat.most
                }
            }
        }
    }
}
