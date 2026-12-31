import QtQuick 2.12

// The line drawings of the Android app, on a square of 24.
Canvas {
    id: glyph

    // One of `lines`.
    property string name
    property color color: Theme.text
    property real weight: 2.5

    readonly property var lines: ({
        back: [[19, 12, 5, 12], [12, 19, 5, 12, 12, 5]],
        more: [[9, 6, 15, 12, 9, 18]],
        down: [[6, 9, 12, 15, 18, 9]],
        check: [[5, 12.5, 10, 17.5, 19, 7]],
        up: [[12, 19, 12, 5], [5, 12, 12, 5, 19, 12]],
        folder: [[3, 6.5, 3, 18.5, 21, 18.5, 21, 8.5, 12, 8.5, 9.5, 6, 3, 6, 3, 6.5]],
        file: [[14, 3, 6, 3, 6, 21, 18, 21, 18, 7, 14, 3], [14, 3, 14, 7, 18, 7]],
        paste: [[9, 5, 5, 5, 5, 21, 19, 21, 19, 5, 15, 5], [9, 3, 15, 3, 15, 7, 9, 7, 9, 3], [9, 12, 15, 12], [9, 16, 13, 16]],
        dots: [[12, 5, 12, 5.1], [12, 12, 12, 12.1], [12, 19, 12, 19.1]],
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
