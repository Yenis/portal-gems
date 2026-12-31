import QtQuick 2.12

// A file or a folder in the browser.
Item {
    id: row

    property var entry
    property real edge
    property bool tickable: true
    // "itself", "within" a folder that is ticked, or "no"
    property string picked: "no"
    // Whether the system makes the previews (platform/Thumbnails.qml).
    property bool thumbnailer: false
    readonly property string text: entry.name
    // A tap on the row, and one on its tick.
    signal opened()
    signal ticked()
    signal clicked()
    onClicked: opened()

    height: Theme.u(60)

    readonly property bool picture: /\.(jpe?g|png|gif|webp|bmp|svg|tiff?)$/i.test(entry.name)
    readonly property bool video: /\.(mp4|m4v|mkv|webm|mov|avi|3gp|ogv)$/i.test(entry.name)

    Rectangle {
        anchors.fill: parent
        color: Theme.codeBg
        visible: area.pressed || row.picked !== "no"
        opacity: area.pressed ? 1 : 0.6
    }
    Item {
        id: icon
        x: row.edge
        anchors.verticalCenter: parent.verticalCenter
        width: Theme.u(40)
        height: width
        Glyph {
            anchors.centerIn: parent
            visible: preview.status !== Image.Ready
            weight: 1.8
            name: row.entry.folder ? "folder" : "file"
            color: row.entry.folder ? Theme.primary : Theme.textMuted
        }
        Image {
            id: preview
            anchors.fill: parent
            asynchronous: true
            autoTransform: true
            fillMode: Image.PreserveAspectCrop
            sourceSize { width: icon.width; height: icon.height }
            source: {
                if (row.entry.folder || !(row.picture || row.video && row.thumbnailer))
                    return "";
                var url = "file://" + encodeURIComponent(row.entry.path).replace(/%2F/g, "/");
                return row.thumbnailer ? "image://thumbnailer/" + url : url;
            }
        }
    }
    Column {
        anchors { left: icon.right; leftMargin: Theme.spacing(3); right: tick.left; verticalCenter: parent.verticalCenter }
        Label {
            width: parent.width
            text: row.entry.name
            wrapMode: Text.NoWrap
            elide: Text.ElideMiddle
        }
        Label {
            width: parent.width
            muted: true
            lineHeight: 1
            font.pixelSize: Theme.fontSmall
            wrapMode: Text.NoWrap
            elide: Text.ElideRight
            text: (row.entry.folder ? "" : App.core.sizeText(row.entry.size) + " \u00b7 ")
                + new Date(row.entry.modified).toLocaleDateString(Qt.locale(App.language), Locale.ShortFormat)
        }
    }
    MouseArea { id: area; anchors.fill: parent; onClicked: row.clicked() }
    Item {
        id: tick
        visible: row.tickable
        anchors.right: parent.right
        width: visible ? row.edge + Theme.u(40) : row.edge
        height: parent.height
        Rectangle {
            x: Theme.u(16)
            anchors.verticalCenter: parent.verticalCenter
            width: Theme.u(24)
            height: width
            radius: Theme.u(6)
            color: row.picked === "no" ? "transparent" : Theme.primary
            opacity: row.picked === "within" ? 0.5 : 1
            border { width: Theme.u(1.5); color: row.picked === "no" ? Theme.textMuted : Theme.primary }
            Glyph {
                anchors.centerIn: parent
                width: Theme.u(18)
                visible: row.picked !== "no"
                name: "check"
                color: Theme.primaryText
            }
        }
        MouseArea { anchors.fill: parent; onClicked: row.ticked() }
    }
}
