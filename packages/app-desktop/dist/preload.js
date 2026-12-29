"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/preload.ts
var preload_exports = {};
module.exports = __toCommonJS(preload_exports);
var import_electron = require("electron");
import_electron.contextBridge.exposeInMainWorld("portalgems", {
  locale: () => import_electron.ipcRenderer.invoke("pg:locale"),
  // One file, or several from one folder: a single file comes back as a
  // file, several as a bundle that is sent in one transfer.
  pickFiles: (defaultDir) => import_electron.ipcRenderer.invoke("pg:pickFiles", defaultDir),
  pickFolder: (defaultDir) => import_electron.ipcRenderer.invoke("pg:pickFolder", defaultDir),
  // What was dropped onto the window - one file, one folder, or several of
  // either - in the shape the pickers return. The paths have to be read
  // here: a renderer no longer sees File.path, and webUtils only exists on
  // this side of the bridge.
  dropped: (files) => import_electron.ipcRenderer.invoke(
    "pg:statDropped",
    files.map((file) => import_electron.webUtils.getPathForFile(file))
  ),
  send: (id, path, code, server) => import_electron.ipcRenderer.invoke("pg:send", id, path, code, server),
  // A folder or a bundle: pack it ("packing" events), then send what was
  // packed under the same id.
  prepareFolder: (id, path) => import_electron.ipcRenderer.invoke("pg:prepareFolder", id, path),
  prepareFiles: (id, paths, bundleName) => import_electron.ipcRenderer.invoke("pg:prepareFiles", id, paths, bundleName),
  sendPrepared: (id, code, server) => import_electron.ipcRenderer.invoke("pg:sendPrepared", id, code, server),
  sendText: (id, text, code, server) => import_electron.ipcRenderer.invoke("pg:sendText", id, text, code, server),
  requestReceive: (id, code, server) => import_electron.ipcRenderer.invoke("pg:requestReceive", id, code, server),
  // Paired connections, opened in two steps under one id: connect stops
  // after the handshake, so the app can store between it and the payload,
  // then one of the calls after it finishes the transfer - or `pairedClose`
  // ends it, telling the other side.
  pairedConnectSend: (id, code, server, hello) => import_electron.ipcRenderer.invoke("pg:pairedConnectSend", id, code, server, hello),
  pairedConnectReceive: (id, code, server, hello) => import_electron.ipcRenderer.invoke("pg:pairedConnectReceive", id, code, server, hello),
  pairedSendFile: (id, path) => import_electron.ipcRenderer.invoke("pg:pairedSendFile", id, path),
  // The archive prepareFolder / prepareFiles packed under the same id.
  pairedSendPrepared: (id) => import_electron.ipcRenderer.invoke("pg:pairedSendPrepared", id),
  pairedSendText: (id, text) => import_electron.ipcRenderer.invoke("pg:pairedSendText", id, text),
  // The offer, parked for accept / acceptDownload / reject like a
  // requestReceive's; a text arrives complete.
  pairedRequest: (id) => import_electron.ipcRenderer.invoke("pg:pairedRequest", id),
  pairedClose: (id) => import_electron.ipcRenderer.invoke("pg:pairedClose", id),
  // A chat message, read without telling the sender: that waits until one of
  // the two calls after it.
  pairedReadText: (id) => import_electron.ipcRenderer.invoke("pg:pairedReadText", id),
  pairedAcknowledge: (id) => import_electron.ipcRenderer.invoke("pg:pairedAcknowledge", id),
  pairedRefuse: (id) => import_electron.ipcRenderer.invoke("pg:pairedRefuse", id),
  // The poll of an open chat: one connection, asked as often as wanted.
  pollOpen: (id, server) => import_electron.ipcRenderer.invoke("pg:pollOpen", id, server),
  pollList: (id) => import_electron.ipcRenderer.invoke("pg:pollList", id),
  pollClose: (id) => import_electron.ipcRenderer.invoke("pg:pollClose", id),
  // Full speed behind other windows and minimised, for an open chat.
  keepRunning: (on) => import_electron.ipcRenderer.invoke("pg:keepRunning", on),
  // The question before the window closes, or null to close without one; and
  // the answer was yes, a moment before it does.
  askBeforeClosing: (words) => import_electron.ipcRenderer.invoke("pg:askBeforeClosing", words),
  onClosing: (cb) => {
    const listener = () => cb();
    import_electron.ipcRenderer.on("pg:closing", listener);
    return () => {
      import_electron.ipcRenderer.removeListener("pg:closing", listener);
    };
  },
  listNameplates: (server) => import_electron.ipcRenderer.invoke("pg:listNameplates", server),
  accept: (id, destDir) => import_electron.ipcRenderer.invoke("pg:accept", id, destDir),
  // Resolves to where the file actually landed: `dir` is the real destination
  // (not necessarily the requested one) and `fallback` is true when the
  // chosen folder was unusable and Downloads was used instead.
  acceptDownload: (id, dir, overwrite) => import_electron.ipcRenderer.invoke("pg:acceptDownload", id, dir, overwrite),
  pickDirectory: () => import_electron.ipcRenderer.invoke("pg:pickDirectory"),
  downloadDirValid: (dir) => import_electron.ipcRenderer.invoke("pg:downloadDirValid", dir),
  statTarget: (dir, fileName) => import_electron.ipcRenderer.invoke("pg:statTarget", dir, fileName),
  reject: (id) => import_electron.ipcRenderer.invoke("pg:reject", id),
  cancel: (id) => import_electron.ipcRenderer.invoke("pg:cancel", id),
  deviceName: () => import_electron.ipcRenderer.invoke("pg:deviceName"),
  version: () => import_electron.ipcRenderer.invoke("pg:version"),
  tempDir: () => import_electron.ipcRenderer.invoke("pg:tempDir"),
  pairsGet: () => import_electron.ipcRenderer.invoke("pg:pairs:get"),
  pairsSet: (json) => import_electron.ipcRenderer.invoke("pg:pairs:set", json),
  writeTemp: (name, content) => import_electron.ipcRenderer.invoke("pg:writeTemp", name, content),
  readText: (path) => import_electron.ipcRenderer.invoke("pg:readText", path),
  deleteFile: (path) => import_electron.ipcRenderer.invoke("pg:deleteFile", path),
  notify: (title, body) => import_electron.ipcRenderer.invoke("pg:notify", title, body),
  onEvent: (cb) => {
    import_electron.ipcRenderer.on("pg:event", (_e, ev) => cb(ev));
  }
});
