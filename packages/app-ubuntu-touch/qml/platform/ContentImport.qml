import QtQuick 2.12
import Lomiri.Content 1.3

/*
 * What other apps hand over, through "Open with" and "Share". Files come as
 * links to the originals, in a folder made for them in this app's cache.
 */
Item {
    // `items`: [{url, text}]. `done` takes that folder away again, not the
    // originals.
    signal incoming(var items, var done)

    function _take(transfer) {
        if (transfer.state !== ContentTransfer.Charged)
            return;
        var items = [];
        for (var i = 0; i < transfer.items.length; i++)
            items.push({ url: "" + transfer.items[i].url, text: "" + transfer.items[i].text });
        incoming(items, function() { transfer.finalize(); });
    }

    Connections {
        target: ContentHub
        function onImportRequested(transfer) { _take(transfer); }
        function onShareRequested(transfer) { _take(transfer); }
    }
}
