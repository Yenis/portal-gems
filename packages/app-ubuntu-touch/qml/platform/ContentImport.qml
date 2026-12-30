import QtQuick 2.12
import Lomiri.Content 1.3

// What other apps hand over, through "Open with" and "Share".
Item {
    signal incoming(var items)

    function _take(transfer) {
        if (transfer.state !== ContentTransfer.Charged)
            return;
        var items = [];
        for (var i = 0; i < transfer.items.length; i++)
            items.push({ url: "" + transfer.items[i].url, text: "" + transfer.items[i].text });
        incoming(items);
    }

    Connections {
        target: ContentHub
        function onImportRequested(transfer) { _take(transfer); }
        function onShareRequested(transfer) { _take(transfer); }
    }
}
