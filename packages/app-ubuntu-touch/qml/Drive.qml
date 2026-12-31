import QtQuick 2.12
import "ui"

/*
 * Pairing, transfers and chat without their screens, for tests: each command
 * does what a screen will do, over the same shared code. Only in builds with
 * PG_TEST. tools/dev.sh sends the commands on a phone, scripts/chat-smoke.py
 * and tools/smoke.py on the computer; what is printed is what the desktop's
 * smoke runs print (packages/app-desktop/src/main.ts).
 */
Item {
    id: drive

    property var core
    property string deviceName: "Ubuntu Touch"
    // Of what is going on: `cancel` aborts it.
    property var going: null
    // Sends that never finished, by device; the app will store them.
    property var attempts: ({})
    property var chat: null
    property var chatWith: null
    property var printed: ({})

    signal say(string line)

    readonly property var commands: ({
        // The servers: rendezvous, and transit if there is one.
        "server": function(urls) {
            App.changeServer({
                choice: "custom", customRendezvousUrl: urls.split(" ")[0], customTransitUrl: urls.split(" ")[1]
            });
        },
        "name": function(name) { deviceName = name; },
        "cancel": function() { if (going) going.abort(); },

        "pair-host": pairHost,
        "pair-join": pairJoin,
        "devices": devices,
        // The codes taken on the server, by their numbers.
        "claimed": function() {
            core.currentServer().then(function(server) {
                return core.listNameplates(server);
            }).then(function(list) { say("CLAIMED:" + list.join(",")); });
        },
        "open": function() {
            core.whatIsOpen().then(function(now) { say("OPEN:" + now.running + ":" + now.kept.join(",")); });
        },
        "remove-devices": removeDevices,

        // To and from the device used last.
        "send-text": function(text) {
            sendPaired(null, function(c, signal) { return c.sendText(text, { signal: signal }); });
        },
        "send": function(path) {
            sendPaired(null, function(c, signal) { return c.sendFile(path, listener(), { signal: signal }); });
        },
        "send-folder": function(path) { sendPaired(folder(path), deliverPrepared); },
        "send-files": function(paths) { sendPaired(files(paths), deliverPrepared); },
        "receive": function(folder) { receivePaired(folder, true); },
        "decline": function() { receivePaired("", false); },

        // With a code.
        "code-send": function(path) {
            withCode(null, function(server, signal) {
                return core.sendFile(path, undefined, server, listener(), { signal: signal });
            });
        },
        "code-text": function(text) {
            withCode(null, function(server, signal) {
                return core.sendText(text, undefined, server, listener(), { signal: signal });
            });
        },
        "code-folder": function(path) { withCode(folder(path), sendPrepared); },
        "code-files": function(paths) { withCode(files(paths), sendPrepared); },
        "code-receive": codeReceive,

        "chat": openChat,
        "say": function(text) { chat.say(text); },
        "chat-cancel": function() { onLast("sending", function(id) { chat.cancel(id); }); },
        "chat-retry": function() { onLast("failed", function(id) { chat.retry(id); }); },
        "chat-leave": function() { chat.leave(); },
        "chat-forget": function() { core.chats.forget(chatWith.id); say("FORGOTTEN"); }
    })

    /** Whether `command` is one of these; it is started then. */
    function run(command, argument) {
        if (!commands[command])
            return false;
        commands[command](argument);
        return true;
    }

    // `job` gets a signal; how it ends is printed as <what>-OK or <what>-FAILED.
    function start(what, job) {
        var mine = new core.AbortController();
        going = mine;
        job(mine.signal).then(function(result) {
            say(what + "-OK" + (result ? ":" + result : ""));
        }, function(error) {
            say(what + "-FAILED:" + (error && error.message !== undefined ? error.message : error));
        });
    }

    function listener() {
        var last = -1;
        return {
            onCode: function(code) { say("CODE:" + code); },
            onTransit: function(info) { say("TRANSIT:" + info); },
            onPacking: function(done, total) { if (done === total) say("PACKED:" + total); },
            onProgress: function(done, total) {
                var tenth = total ? Math.floor(done * 10 / total) : 10;
                if (tenth !== last)
                    say("PROGRESS:" + tenth * 10);
                last = tenth;
            }
        };
    }

    function latest() {
        return core.loadDevices().then(function(list) {
            if (list.length === 0)
                throw new Error("nothing is paired");
            return list[0];
        });
    }

    // --- Pairing

    function pairHost() {
        start("PAIR", function(signal) {
            var payload = core.createPairingPayload(deviceName);
            return core.currentServer().then(function(server) {
                var printer = { onCode: function(code) { say("PAIR-CODE:" + code); } };
                return core.sendText(core.encodePairingPayload(payload), undefined, server, printer, { signal: signal });
            }).then(function() {
                return core.waitForPairingAsDisplayer(payload, signal);
            }).then(function(device) {
                say("PAIRED-WITH:" + device.name);
            });
        });
    }

    function pairJoin(code) {
        start("PAIR", function(signal) {
            return core.receivePairingInvitation(code, signal).then(function(payload) {
                return core.completePairingAsScanner(payload, deviceName, signal);
            }).then(function(device) {
                say("PAIRED-WITH:" + device.name);
            });
        });
    }

    // The secrets themselves are not for a log: their fingerprints are.
    function devices() {
        core.loadDevices().then(function(list) {
            say("DEVICES:" + list.length);
            list.forEach(function(d) {
                var prints = [d.secret, d.candidate, d.old].map(function(secret) {
                    return secret ? core.baseFingerprint(secret) : "-";
                });
                say("PAIR-SLOTS:" + d.name + ":" + prints.join(","));
            });
        });
    }

    function removeDevices() {
        core.devices.update(function() { return []; }).then(function() {
            say("REMOVED");
        }, function(error) {
            say("REMOVE-FAILED:" + error.message);
        });
    }

    // --- Transfers

    function folder(path) {
        return function(signal) { return core.prepareFolder(path, listener(), { signal: signal }); };
    }
    function files(paths) {
        return function(signal) {
            return core.prepareFiles(paths.split("|"), "Selection", listener(), { signal: signal });
        };
    }
    function deliverPrepared(connection, signal, prepared) {
        return connection.sendPrepared(prepared, listener(), { signal: signal });
    }
    function sendPrepared(server, signal, prepared) {
        return core.sendPrepared(prepared, undefined, server, listener(), { signal: signal });
    }

    // `job`, after packing if that is needed, and without leaving the archive.
    function packed(prepare, signal, job) {
        return (prepare ? prepare(signal) : Promise.resolve(null)).then(function(prepared) {
            var drop = function() { if (prepared) prepared.drop(); };
            return job(prepared).then(drop, function(error) { drop(); throw error; });
        });
    }

    function withCode(prepare, send) {
        start("SEND", function(signal) {
            return packed(prepare, signal, function(prepared) {
                return core.currentServer().then(function(server) { return send(server, signal, prepared); });
            });
        });
    }

    function sendPaired(prepare, deliver) {
        start("SEND", function(signal) {
            return packed(prepare, signal, function(prepared) {
                return latest().then(function(device) {
                    return core.sendPaired(device.id, signal, {
                        chooseCode: function(now) {
                            var attempt = core.nextSendAttempt(attempts, now.id);
                            attempts = core.withSendStarted(attempts, now.id, attempt);
                            return Promise.resolve(core.deriveCode(now.secret, core.currentBucket(), attempt));
                        },
                        onWaiting: function() { say("WAITING"); },
                        onMet: function() { say("MET"); },
                        deliver: function(connection) { return deliver(connection, signal, prepared); }
                    }).then(function() {
                        attempts = core.withSendFinished(attempts, device.id);
                    });
                });
            });
        });
    }

    // Accepts or declines, and says what there was.
    function take(incoming, folder, accept, signal) {
        if (incoming.text() !== undefined) {
            say("TEXT:" + incoming.text());
            return Promise.resolve();
        }
        var inside = incoming.folderOffer();
        say("OFFER:" + (inside ? JSON.stringify(inside) : incoming.fileName() + ":" + incoming.fileSize()));
        if (!accept)
            return incoming.reject().then(function() { return "declined"; });
        return incoming.accept(folder || files.downloads, listener(), { signal: signal });
    }

    function receivePaired(folder, accept) {
        start("RECEIVE", function(signal) {
            return latest().then(function(device) {
                return core.receivePaired(device.id, signal);
            }).then(function(found) {
                return take(found.incoming, folder, accept, signal).then(function(saved) {
                    if (saved === "declined") {
                        found.end();
                        return saved;
                    }
                    return found.finish().then(function() { return saved; });
                }, function(error) {
                    found.end();
                    throw error;
                });
            });
        });
    }

    function codeReceive(argument) {
        var code = argument.split(" ")[0], folder = argument.substring(code.length + 1);
        start("RECEIVE", function(signal) {
            return core.currentServer().then(function(server) {
                return core.requestReceive(code, server, { signal: signal });
            }).then(function(incoming) {
                return take(incoming, folder, true, signal);
            });
        });
    }

    // --- Chat

    function openChat() {
        latest().then(function(device) {
            if (!core.canChat(device))
                throw new Error("this device cannot chat");
            if (!chatWith)
                core.chats.subscribe(show);
            chatWith = device;
            chat = core.chats.open(device);
            say("READY");
        }).catch(function(error) {
            say("CHAT-FAILED:" + error.message);
        });
    }

    // On the last message that has the button for it.
    function onLast(status, act) {
        var of = core.chats.view(chatWith.id).conversation.entries.filter(function(e) {
            return e.status === status || status === "sending" && e.status === "queued";
        });
        if (of.length)
            act(of[of.length - 1].id);
    }

    function once(key, line) {
        if (printed[key] === line)
            return;
        printed[key] = line;
        say(line.replace(/\n/g, "\\n"));
    }

    function show() {
        var view = core.chats.view(chatWith.id);
        view.conversation.entries.forEach(function(e) {
            if (e.from === "them")
                once(e.id, "RECEIVED:" + e.id + ":" + e.text);
            else if (e.status === "sending")
                once(e.id, "SENDING:" + e.id + ":" + e.text);
            else if (e.status === "sent")
                once(e.id, "SENT:" + e.id);
            else if (e.status === "failed")
                once(e.id, "FAILED:" + e.id + ":" + e.failure);
        });
        if (view.serverTrouble || printed.trouble)
            once("trouble", "NOTICE:server-trouble:" + view.serverTrouble);
        if (view.outOfStep || printed.step)
            once("step", "NOTICE:out-of-step:" + view.outOfStep);
    }
}
