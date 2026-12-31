import QtQuick 2.12

// While `on`, the screen stays on (Shell.qml).
QtObject {
    property bool on: false
    onOnChanged: App.busy += on ? 1 : -1
    Component.onDestruction: if (on) App.busy -= 1
}
