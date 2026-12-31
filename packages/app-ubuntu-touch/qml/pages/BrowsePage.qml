import QtQuick 2.12
import "../ui"

/*
 * The files of the phone: to tick what is sent, across folders, or with
 * `saving` to choose the folder that received files go to.
 */
Item {
    id: page

    property bool saving: false
    // The paired device it is for, or nothing for a code.
    property var device: null
    // Called with the path that was chosen, when `saving`.
    property var chosen: null
    readonly property bool locked: false

    property var picked: []
    property var here: ({ entries: [], name: "", parent: "", path: "" })
    property bool newest: App.core.setting("pg-browse-newest") === "1"
    // How far each folder was scrolled, to find the place again going up.
    property var scrolled: ({})
    property bool naming: false
    property string problem: ""

    readonly property real edge: Theme.spacing(5)
    readonly property alias view: list

    function placeName(path, name) { return path === files.home ? App.t("touch.home") : name; }

    function go(path) {
        var found = files.look(path, newest, saving);
        if (found.error !== undefined) {
            problem = App.t("touch.unreadable");
            return false;
        }
        scrolled[here.path] = list.contentY - list.originY;
        problem = "";
        naming = false;
        here = found;
        scrollTo(scrolled[path] || 0);
        if (!saving)
            App.core.changeSetting("pg-browse-folder", path);
        return true;
    }

    // Again, as something may have changed; the place stays.
    function refresh() {
        var found = files.look(here.path, newest, saving);
        if (found.error !== undefined) {
            go(files.home);
            return;
        }
        var y = list.contentY - list.originY;
        here = found;
        scrollTo(y);
    }

    // From the top, which is `originY` and not 0: the way up is above the first file.
    function scrollTo(y) {
        list.forceLayout();
        list.positionViewAtBeginning();
        y = Math.min(y, list.contentHeight - list.height);
        if (y > 0)
            list.contentY = list.originY + y;
    }

    function toggle(entry) { picked = App.core.withToggled(picked, entry); }

    Component.onCompleted: {
        var last = App.core.setting(saving ? App.core.DOWNLOAD_FOLDER : "pg-browse-folder");
        if (!(last && go(last)) && !go(files.downloads))
            go(files.home);
        problem = "";
    }
    Connections {
        target: Qt.application
        function onStateChanged() {
            if (Qt.application.state === Qt.ApplicationActive)
                page.refresh();
        }
    }
    // The system's previews, where it has them.
    Loader { id: thumbnails; source: "../platform/Thumbnails.qml" }

    MouseArea { anchors.fill: parent; onClicked: page.forceActiveFocus() }

    Header {
        id: header
        x: page.edge
        y: page.edge
        width: parent.width - 2 * x
        title: page.device ? App.t("touch.sendTo", { name: App.core.deviceLabel(page.device) })
            : App.t(page.saving ? "touch.folderTitle" : "touch.chooseTitle")
    }

    ListView {
        id: places
        anchors { top: header.bottom; topMargin: Theme.spacing(3); left: parent.left; right: parent.right }
        height: Theme.u(38)
        orientation: ListView.Horizontal
        leftMargin: page.edge
        rightMargin: page.edge
        spacing: Theme.spacing(2)
        clip: true
        model: files.places()
        // Keeps the button of this folder in sight.
        currentIndex: model.map(function(place) { return place.path; }).indexOf(page.here.path)
        highlightMoveDuration: 150
        delegate: Chip {
            text: page.placeName(modelData.path, modelData.name)
            on: page.here.path === modelData.path
            onClicked: page.go(modelData.path)
        }
    }

    Item {
        id: bar
        anchors { top: places.bottom; topMargin: Theme.spacing(2) }
        x: page.edge
        width: parent.width - 2 * x
        height: Theme.u(40)
        Label {
            anchors { left: parent.left; right: order.left; rightMargin: Theme.spacing(2); verticalCenter: parent.verticalCenter }
            text: page.placeName(page.here.path, page.here.name)
            font { pixelSize: Theme.fontSubtitle; weight: Font.DemiBold }
            wrapMode: Text.NoWrap
            elide: Text.ElideMiddle
        }
        Chip {
            id: order
            anchors { right: parent.right; verticalCenter: parent.verticalCenter }
            text: App.t(page.newest ? "touch.byNewest" : "touch.byName")
            onClicked: {
                page.newest = !page.newest;
                App.core.changeSetting("pg-browse-newest", page.newest ? "1" : "");
                page.refresh();
                page.scrollTo(0);
            }
        }
    }

    ListView {
        id: list
        anchors {
            top: bar.bottom; topMargin: Theme.spacing(2)
            left: parent.left; right: parent.right; bottom: foot.top
        }
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        model: page.here.entries
        header: Item {
            readonly property alias text: upText.text
            signal clicked()
            onClicked: page.go(page.here.parent)
            width: list.width
            height: visible ? Theme.u(48) : 0
            visible: page.here.parent !== ""
            Glyph {
                id: upGlyph
                x: page.edge + Theme.u(10)
                anchors.verticalCenter: parent.verticalCenter
                width: Theme.u(20)
                name: "up"
                color: Theme.textMuted
            }
            Label {
                id: upText
                readonly property string to: page.here.parent
                x: page.edge + Theme.u(52)
                width: parent.width - x - page.edge
                anchors.verticalCenter: parent.verticalCenter
                muted: true
                wrapMode: Text.NoWrap
                elide: Text.ElideMiddle
                text: App.t("touch.up", { name: page.placeName(to, to.substring(to.lastIndexOf("/") + 1) || "/") })
            }
            MouseArea { anchors.fill: parent; onClicked: parent.clicked() }
        }
        delegate: FileRow {
            width: list.width
            edge: page.edge
            entry: modelData
            tickable: !page.saving
            picked: App.core.pickedAs(page.picked, modelData.path)
            thumbnailer: thumbnails.status === Loader.Ready
            onOpened: if (modelData.folder) page.go(modelData.path); else page.toggle(modelData)
            onTicked: page.toggle(modelData)
        }
        Label {
            anchors.centerIn: parent
            width: parent.width - 2 * page.edge
            horizontalAlignment: Text.AlignHCenter
            visible: list.count === 0
            muted: true
            text: App.t(page.saving ? "touch.noFolders" : "touch.empty")
        }
    }

    // What is done with it.
    Rectangle {
        id: foot
        anchors { left: parent.left; right: parent.right; bottom: parent.bottom }
        visible: page.saving || page.picked.length > 0 || page.problem !== ""
        height: visible ? footer.height + 2 * Theme.spacing(3) : 0
        color: Theme.surface
        Rectangle { width: parent.width; height: Theme.line; color: Theme.border }
        MouseArea { anchors.fill: parent }

        Column {
            id: footer
            x: page.edge
            y: Theme.spacing(3)
            width: parent.width - 2 * x
            spacing: Theme.spacing(2)

            Label {
                visible: text !== ""
                width: parent.width
                color: Theme.danger
                font.pixelSize: Theme.fontSmall
                text: page.problem !== "" ? page.problem
                    : page.saving && !page.here.writable ? App.t("touch.readOnly") : ""
            }

            Row {
                visible: !page.saving && page.picked.length > 0
                width: parent.width
                spacing: Theme.spacing(2)
                Label {
                    width: parent.width - clear.width - send.width - 2 * parent.spacing
                    anchors.verticalCenter: parent.verticalCenter
                    text: App.core.itemsText(App.t, App.core.countBundle(page.picked.map(function(p) {
                        return { isFolder: p.folder };
                    })))
                }
                PushButton {
                    id: clear
                    width: Theme.u(96)
                    ghost: true
                    text: App.t("touch.clear")
                    onClicked: page.picked = []
                }
                PushButton {
                    id: send
                    width: Theme.u(110)
                    text: App.t("devices.send")
                    onClicked: App.open("Send", { what: { items: page.picked }, device: page.device })
                }
            }

            Field {
                id: nameField
                visible: page.naming
                placeholder: App.t("touch.newFolderName")
                onAccepted: page.makeFolder()
            }
            Row {
                visible: page.saving
                width: parent.width
                spacing: Theme.spacing(2)
                PushButton {
                    width: (parent.width - parent.spacing) / 2
                    ghost: true
                    enabled: page.naming || page.here.writable === true
                    text: App.t(page.naming ? "common.cancel" : "touch.newFolder")
                    onClicked: {
                        page.problem = "";
                        page.naming = !page.naming;
                        nameField.text = "";
                        if (page.naming)
                            nameField.input.forceActiveFocus();
                    }
                }
                PushButton {
                    width: (parent.width - parent.spacing) / 2
                    enabled: page.naming ? nameField.text.trim() !== "" : page.here.writable === true
                    text: App.t(page.naming ? "touch.newFolder" : "touch.saveHere")
                    onClicked: {
                        if (page.naming)
                            return page.makeFolder();
                        page.chosen(page.here.path);
                        App.back();
                    }
                }
            }
        }
    }

    function makeFolder() {
        if (nameField.text.trim() === "")
            return;
        var made = files.createFolder(here.path, nameField.text.trim());
        if (made.path !== undefined)
            go(made.path);
        else
            problem = App.t("touch.newFolderFailed", { reason: made.error });
    }
}
