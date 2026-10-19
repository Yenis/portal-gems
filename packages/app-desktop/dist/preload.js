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
