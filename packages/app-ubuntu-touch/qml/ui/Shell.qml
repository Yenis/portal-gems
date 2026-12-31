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
        else if (!stack.itemAt(App.pages.count - 1).item.locked)
            App.back();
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
}
