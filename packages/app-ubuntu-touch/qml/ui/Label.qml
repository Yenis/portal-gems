import QtQuick 2.12

// A text of the page: body size, wrapped to the width it is given.
Text {
    property bool muted: false

    color: muted ? Theme.textMuted : Theme.text
    font.pixelSize: Theme.fontBody
    lineHeight: muted ? 1.15 : 1
    wrapMode: Text.Wrap
    textFormat: Text.PlainText
    linkColor: Theme.primary
}
