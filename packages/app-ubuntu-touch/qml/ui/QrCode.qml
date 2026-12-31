import QtQuick 2.12

// `text` as a QR code: black on white in every theme, or it is not read.
Rectangle {
    id: code

    property string text
    readonly property var rows: text === "" ? [] : App.core.qrRows(text)

    height: width
    radius: Theme.radius
    color: "white"

    Canvas {
        // Whole pixels for every square, and four squares of white around.
        readonly property int square: Math.floor(code.width / (code.rows.length + 8))
        anchors.centerIn: parent
        width: square * code.rows.length
        height: width
        onSquareChanged: requestPaint()
        onPaint: {
            var c = getContext("2d");
            c.reset();
            c.fillStyle = "black";
            for (var y = 0; y < code.rows.length; y++) {
                for (var x = 0; x < code.rows.length; x++) {
                    if (code.rows[y][x] === "1")
                        c.fillRect(x * square, y * square, square, square);
                }
            }
        }
        Connections { target: code; function onRowsChanged() { code.children[0].requestPaint(); } }
    }
}
