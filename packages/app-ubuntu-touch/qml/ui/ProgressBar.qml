import QtQuick 2.12

Column {
    id: bar
    property int percent: 0

    width: parent ? parent.width : 0
    spacing: Theme.spacing(2)

    Rectangle {
        width: parent.width
        height: Theme.u(10)
        radius: height / 2
        color: Theme.codeBg
        Rectangle {
            width: Math.max(height, parent.width * Math.min(100, bar.percent) / 100)
            height: parent.height
            radius: height / 2
            color: Theme.primary
        }
    }
    Label { muted: true; text: App.t("transfer.progress", { pct: bar.percent }) }
}
