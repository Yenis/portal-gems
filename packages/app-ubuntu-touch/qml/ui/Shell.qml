import QtQuick 2.12
import QtQuick.Window 2.12

/*
 * The pages, one over the other. Those underneath stay as they are, so that
 * going back finds the page where it was left.
 */
FocusScope {
    id: shell
    focus: true

    // The part of the window the keyboard leaves.
    readonly property real keyboard: Qt.inputMethod.visible
        ? Qt.inputMethod.keyboardRectangle.height / Screen.devicePixelRatio : 0

    Rectangle { anchors.fill: parent; color: Theme.background }

    Loader {
        source: "../platform/ScreenOn.qml"
        onLoaded: item.on = Qt.binding(function() { return App.busy > 0; })
    }
    Loader {
        source: "../platform/BackgroundRunning.qml"
        onLoaded: App.background = item
    }
    Loader {
        source: "../platform/ContentImport.qml"
        onLoaded: item.incoming.connect(App.shared)
    }

    Repeater {
        id: stack
        model: App.pages
        Loader {
            width: shell.width
            height: shell.height - shell.keyboard
            visible: index === App.pages.count - 1
            Component.onCompleted: setSource("../pages/" + page + "Page.qml", App.given[index])
        }
    }

    Keys.onPressed: {
        if (event.key !== Qt.Key_Back && event.key !== Qt.Key_Escape)
            return;
        event.accepted = true;
        if (App.choosing)
            App.choosing = null;
        else if (App.asking)
            App.asking = null;
        else if (App.editing)
            App.editing = null;
        else if (!stack.itemAt(App.pages.count - 1).item.locked)
            App.back();
    }

    // Cut, copy and paste, beside the text it is about.
    Rectangle {
        id: menu
        readonly property var on: App.editing
        visible: on !== null
        width: actions.width + 2 * Theme.spacing(1)
        height: actions.height
        radius: Theme.radius
        color: Theme.surface
        border { width: Theme.line; color: Theme.primary }

        function place() {
            if (!on)
                return;
            var gap = Theme.spacing(2), at = on.mapToItem(shell, 0, 0);
            x = Math.max(gap, Math.min(at.x, shell.width - width - gap));
            y = at.y - height - gap;
            // No room above it: below, and over a field that is that tall.
            if (y < gap)
                y = Math.min(at.y + on.height + gap, shell.height - shell.keyboard - height - gap);
        }
        // The page moves for the keyboard, and when it is scrolled.
        Timer { interval: 60; repeat: true; triggeredOnStart: true; running: menu.visible; onTriggered: menu.place() }

        MouseArea { anchors.fill: parent }
        Flow {
            id: actions
            x: Theme.spacing(1)
            width: Math.min(full, shell.width - 4 * Theme.spacing(2))
            property real full: 0
            Repeater {
                model: {
                    if (!menu.on)
                        return [];
                    var own = !menu.on.input.readOnly, some = menu.on.selected, all = [];
                    if (own && some) all.push("cut");
                    if (some) all.push("copy");
                    if (own) all.push("paste");
                    if (menu.on.input.length > menu.on.input.selectedText.length) all.push("selectAll");
                    return all;
                }
                Item {
                    readonly property string text: App.t("touch." + modelData)
                    signal clicked()
                    onClicked: menu.on[modelData]()
                    width: caption.width + 2 * Theme.spacing(3)
                    height: Theme.u(44)
                    opacity: area.pressed ? 0.6 : 1
                    Component.onCompleted: actions.full += width
                    Component.onDestruction: actions.full -= width
                    Label { id: caption; anchors.centerIn: parent; text: parent.text; wrapMode: Text.NoWrap }
                    MouseArea { id: area; anchors.fill: parent; onClicked: parent.clicked() }
                }
            }
        }
    }

    // A list to choose from.
    Rectangle {
        anchors.fill: parent
        visible: App.choosing !== null
        color: "#66000000"
        MouseArea { anchors.fill: parent; onClicked: App.choosing = null }

        Rectangle {
            anchors.centerIn: parent
            width: Math.min(parent.width - 2 * Theme.spacing(6), Theme.u(420))
            height: Math.min(parent.height - 2 * Theme.spacing(6), options.height + 2 * Theme.spacing(4))
            radius: Theme.radiusLarge
            color: Theme.surface
            border { width: Theme.line; color: Theme.border }
            MouseArea { anchors.fill: parent }

            Flickable {
                anchors { fill: parent; margins: Theme.spacing(4) }
                contentHeight: options.height
                boundsBehavior: Flickable.StopAtBounds
                clip: true
                Column {
                    id: options
                    width: parent.width
                    spacing: Theme.spacing(2)
                    Repeater {
                        model: App.choosing ? App.choosing.options : []
                        ChoiceRow {
                            text: modelData.name
                            chosen: modelData.id === App.choosing.chosen
                            onClicked: {
                                // This row goes with the list: ask for it last.
                                var run = App.choosing.run, id = modelData.id;
                                App.choosing = null;
                                run(id);
                            }
                        }
                    }
                }
            }
        }
    }

    // Something that cannot be undone.
    Rectangle {
        anchors.fill: parent
        visible: App.asking !== null
        color: "#66000000"
        MouseArea { anchors.fill: parent; onClicked: App.asking = null }

        Card {
            readonly property var on: App.asking || { title: "", body: "", yes: "" }
            anchors.centerIn: parent
            width: Math.min(parent.width - 2 * Theme.spacing(6), Theme.u(420))
            title: on.title
            Label { width: parent.width; text: parent.parent.on.body }
            PushButton {
                ghost: true
                danger: true
                text: parent.parent.on.yes
                onClicked: {
                    var run = App.asking.run;
                    App.asking = null;
                    run();
                }
            }
            PushButton { ghost: true; text: App.t("common.cancel"); onClicked: App.asking = null }
        }
    }
}
