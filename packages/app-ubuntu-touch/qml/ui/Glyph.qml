import QtQuick 2.12

// The line drawings of the Android app, on a square of 24.
Canvas {
    id: glyph

    // "back", "down", "check" or "info"
    property string name
    property color color: Theme.text
    property real weight: 2.5

    readonly property var lines: ({
        back: [[19, 12, 5, 12], [12, 19, 5, 12, 12, 5]],
        down: [[6, 9, 12, 15, 18, 9]],
        check: [[5, 12.5, 10, 17.5, 19, 7]],
        info: [[12, 11, 12, 16.5], [12, 7.5, 12, 7.6]]
    })

    width: Theme.u(24)
    height: width
    onColorChanged: requestPaint()
    onNameChanged: requestPaint()

    onPaint: {
        var c = getContext("2d");
        c.reset();
        c.scale(width / 24, height / 24);
        c.strokeStyle = color;
        c.lineWidth = weight;
        c.lineCap = "round";
        c.lineJoin = "round";
        var all = lines[name] || [];
        for (var i = 0; i < all.length; i++) {
            c.beginPath();
            c.moveTo(all[i][0], all[i][1]);
            for (var n = 2; n < all[i].length; n += 2)
                c.lineTo(all[i][n], all[i][n + 1]);
            c.stroke();
        }
        if (name === "info") {
            c.beginPath();
            c.arc(12, 12, 10, 0, 2 * Math.PI);
            c.stroke();
        }
    }
}
