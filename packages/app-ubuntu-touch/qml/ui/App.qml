pragma Singleton
import QtQuick 2.12
import "../js/core.js" as Shared

/*
 * What every page needs: the shared code, the settings that change how all of
 * them look, and the way from page to page.
 *
 * core.js is imported here and nowhere else. Each file that imports it would
 * get a copy of its own, with its own devices and its own chats.
 */
QtObject {
    id: app

    // Evaluated once, by whoever asks first.
    readonly property var core: {
        Shared.Core.connect(host);
        Shared.Core.connectEngine(engine);
        return Shared.Core;
    }

    // --- Language

    property string language: core.languageFor([core.setting("language"), Qt.locale().name])

    function chooseLanguage(id) {
        language = id;
        core.changeSetting("language", id);
    }

    // The text for `key`. A binding that uses it follows the language.
    function t(key, values) {
        return core.translate(language, key, values);
    }

    // --- Servers, as packages/core/src/servers.ts has them

    property var server: core.DEFAULT_SERVER_SETTINGS
    // The text that names the choice, under `settings.server`.
    readonly property string serverName: core.SERVER_CHOICE_KEYS[server.choice]

    function changeServer(changes) {
        server = Object.assign({}, server, changes);
        core.saveServerSettings(server);
    }

    // --- Chat

    property bool chatOn: core.setting("pg-chat") === "1"
    // "on", "off", or "public-server", where there is none.
    readonly property string chatState: core.chatState(chatOn, server)

    function switchChat(on) {
        chatOn = on;
        core.changeSetting("pg-chat", on ? "1" : "");
        if (!on)
            core.chats.forgetAll();
    }

    // --- Pages: "Home" is always at the bottom, the last one is shown

    readonly property ListModel pages: ListModel {}
    // What each was opened with, in the same order: its properties.
    property var given: []

    function open(page, properties) {
        given = given.concat([properties || {}]);
        pages.append({ page: page });
    }

    function back() {
        if (pages.count < 2)
            return;
        given = given.slice(0, -1);
        pages.remove(pages.count - 1);
        if (floors.length > 1 && pages.count === floors[floors.length - 1])
            floors = floors.slice(0, -1);
    }

    // What came in between goes over the pages there are, and they go on: a
    // chat, or a code that waits. How many those were, each time.
    property var floors: [1]

    // To the page that was there before what is done now: mostly home.
    function home() {
        var floor = floors[floors.length - 1];
        while (pages.count > floor)
            back();
    }

    // --- What other apps share with this one

    // `items`: [{url, text}]; `done` is called when they are not needed any
    // more. Asks first where to send them.
    function shared(items, done) {
        asking = choosing = editing = null;
        // One that was not answered yet makes room.
        if (pages.count > 0 && pages.get(pages.count - 1).page === "Share")
            back();
        floors = floors.concat([pages.count]);
        open("Share", { what: core.sharedToSend(items, files), done: done });
    }

    // --- The paired devices, as they are stored

    property var devices: []
    property string devicesTrouble: ""

    // The code in the field on the home page, until it was used.
    property string typedCode: ""

    // --- The phone, as far as Shell.qml finds it there

    // How many things go on that the screen has to stay on for (Busy.qml).
    property int busy: 0
    // platform/BackgroundRunning.qml, or null.
    property var background: null
    readonly property bool runsOn: background !== null && background.exempt
    // Whether the app was left. The system says "suspended" to one that it is
    // about to freeze, 1.4 s before it does. One that runs on only becomes
    // inactive - as any does while the panel is pulled down over it.
    property int state: Qt.application.state
    readonly property bool away: state === Qt.ApplicationSuspended
        || state === Qt.ApplicationHidden || (runsOn && state !== Qt.ApplicationActive)

    // The Editing.qml whose menu is shown, or null.
    property var editing: null

    // --- Questions and lists, shown over the page by Shell.qml

    // {title, body, yes, run: function()}
    property var asking: null

    // {options: [{id, name}], chosen, run: function(id)}
    property var choosing: null

    Component.onCompleted: {
        host.ending.connect(core.storeSettings);
        core.loadServerSettings().then(function(stored) { app.server = stored; });
        core.watchDevices(function(list) {
            app.devices = list.devices;
            app.devicesTrouble = list.error;
        });
        files.unstageOld(core.setting(core.DOWNLOAD_FOLDER) || files.downloads);
        files.dropOldShared();
        open("Home");
    }
}
