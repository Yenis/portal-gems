import QtQuick 2.12
import GSettings 1.0

/*
 * Whether the app is frozen when it is left. Ubuntu Touch freezes an app a
 * few seconds after it leaves the foreground, unless its package is in the
 * system setting `com.canonical.qtmir lifecycle-exempt-appids`. The list is
 * the system's and the one record of the choice. From GemPlayer.
 */
Item {
    id: background
    property bool exempt: false

    GSettings {
        id: lifecycle
        schema.id: "com.canonical.qtmir"
        onChanged: if (key === "lifecycleExemptAppids") background._read()
    }

    function _list() {
        var kept = lifecycle.lifecycleExemptAppids;
        var list = [];
        for (var i = 0; kept && i < kept.length; i++)
            list.push("" + kept[i]);
        return list;
    }

    function _read() {
        exempt = _list().indexOf(Qt.application.name) >= 0;
    }

    // Adds the app to the list, or takes it out. The other names stay.
    function setExempt(on) {
        var list = _list().filter(function(name) { return name !== Qt.application.name; });
        if (on)
            list.push(Qt.application.name);
        lifecycle.lifecycleExemptAppids = list;
        _read();
    }

    Component.onCompleted: _read()
}
