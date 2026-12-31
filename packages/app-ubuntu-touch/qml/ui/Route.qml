import QtQuick 2.12

// Which server the two sides meet on and, once they are connected, whether
// directly or through its relay.
Label {
    property string kind      // "send" or "receive"
    property var direct: null

    width: parent ? parent.width : 0
    muted: true
    text: direct ? App.t("transfer." + kind + "Direct")
        : App.t("transfer." + kind + (direct === false ? "ViaRelay" : "Via"),
                { server: App.t("settings.server." + App.serverName) })
}
