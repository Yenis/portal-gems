import QtQuick 2.12
import QtSystemInfo 5.0

// Keeps the screen on while `on`.
ScreenSaver {
    property bool on: false
    screenSaverEnabled: !on
}
