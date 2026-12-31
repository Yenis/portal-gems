import QtQuick 2.12
import QtQuick.Window 2.12
import "ui"

Window {
    id: win
    width: Theme.u(400)
    height: Theme.u(760)
    visible: true
    title: App.t("app.name")
    color: Theme.background

    Shell { id: shell; anchors.fill: parent }

    // An app that was left may never get to run again.
    Connections {
        target: Qt.application
        function onStateChanged() {
            if (Qt.application.state !== Qt.ApplicationActive)
                App.core.storeSettings();
        }
    }

    // Test builds are driven from outside. The others do not have the file.
    Loader {
        active: host.test
        source: host.test ? "Remote.qml" : ""
        onLoaded: item.win = win
    }
}
