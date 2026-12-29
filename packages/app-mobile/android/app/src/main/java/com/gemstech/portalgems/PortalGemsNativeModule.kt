package com.gemstech.portalgems

import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.MimeTypeMap
import android.widget.EditText
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.documentfile.provider.DocumentFile
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableNativeArray
import com.facebook.react.bridge.WritableNativeMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.UIManagerHelper
import com.google.zxing.integration.android.IntentIntegrator
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * App-side helpers the Rust engine cannot provide:
 *  - SAF: copy a content:// URI into app storage so Rust gets a real path
 *  - MediaStore: publish a received file into the public Downloads collection
 *  - Foreground service control for the duration of a transfer, and for a chat
 *    while the app is not on screen
 */
class PortalGemsNativeModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    // IntentIntegrator.REQUEST_CODE is 49374; stay clear of it.
    private const val PICK_DIR_REQUEST = 49375
    private const val PICK_SEND_FOLDER_REQUEST = 49376
    private const val FINISHED_CHANNEL_ID = "finished"
    // TransferService holds 4242 for as long as a transfer runs.
    private const val FIRST_FINISHED_ID = 5000
    // How far the packing of an outgoing folder or bundle has got.
    private const val PACK_PROGRESS_EVENT = "pgPackProgress"
    // A chat was closed from its notification, or with the whole app.
    private const val CHAT_CLOSED_EVENT = "pgChatClosed"
  }

  /**
   * Where files wait on their way in (`incoming`) and out (`outgoing`).
   *
   * Not the cache directory: Android empties that whenever storage runs low,
   * with the app open and a transfer under way. A picked file was gone before
   * the other device had answered, and the missing `incoming` directory made
   * every receive fail until the app was restarted. Nothing here is removed
   * by the system, so the app removes it: each file once it is done with,
   * and whatever a killed process left behind at the next start
   * (`clearStaging`).
   */
  private val stagingRoot: File
    get() = File(reactApplicationContext.noBackupFilesDir, "transfers")

  private fun stagingDir(name: String): File {
    val dir = File(stagingRoot, name)
    dir.mkdirs()
    return dir
  }

  private var scanPromise: Promise? = null
  private var pickDirPromise: Promise? = null
  private var pickSendFolderPromise: Promise? = null

  private val activityListener: ActivityEventListener =
    object : BaseActivityEventListener() {
      override fun onActivityResult(
        activity: Activity,
        requestCode: Int,
        resultCode: Int,
        data: Intent?
      ) {
        if (requestCode == PICK_DIR_REQUEST) {
          val promise = pickDirPromise ?: return
          pickDirPromise = null
          val uri = data?.data
          if (resultCode != Activity.RESULT_OK || uri == null) {
            promise.resolve(null) // user backed out
            return
          }
          try {
            reactApplicationContext.contentResolver.takePersistableUriPermission(
              uri,
              Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
            val label =
              DocumentFile.fromTreeUri(reactApplicationContext, uri)?.name
                ?: uri.lastPathSegment ?: uri.toString()
            promise.resolve(
              WritableNativeMap().apply {
                putString("uri", uri.toString())
                putString("label", label)
              }
            )
          } catch (e: Exception) {
            promise.reject("pick_dir_failed", e.message, e)
          }
          return
        }
        if (requestCode == PICK_SEND_FOLDER_REQUEST) {
          val promise = pickSendFolderPromise ?: return
          pickSendFolderPromise = null
          val uri = data?.data
          if (resultCode != Activity.RESULT_OK || uri == null) {
            promise.resolve(null) // user backed out
            return
          }
          try {
            val name =
              DocumentFile.fromTreeUri(reactApplicationContext, uri)?.name
                ?: uri.lastPathSegment ?: "folder"
            promise.resolve(
              WritableNativeMap().apply {
                putString("uri", uri.toString())
                putString("name", name)
              }
            )
          } catch (e: Exception) {
            promise.reject("pick_folder_failed", e.message, e)
          }
          return
        }
        if (requestCode != IntentIntegrator.REQUEST_CODE) return
        val promise = scanPromise ?: return
        scanPromise = null
        val result = IntentIntegrator.parseActivityResult(resultCode, data)
        promise.resolve(result?.contents) // null when the user backed out
      }
    }

  init {
    reactContext.addActivityEventListener(activityListener)
  }

  override fun getName() = "PortalGemsNative"

  override fun getConstants(): Map<String, Any> {
    val deviceName =
      Settings.Global.getString(reactApplicationContext.contentResolver, "device_name")
        ?: Build.MODEL
    // The version of the build that is actually installed, for the About
    // screen - not one copied into the JavaScript at some earlier point.
    val appVersion = try {
      reactApplicationContext.packageManager
        .getPackageInfo(reactApplicationContext.packageName, 0).versionName ?: ""
    } catch (e: Exception) {
      ""
    }
    return mapOf(
      "appVersion" to appVersion,
      "incomingDir" to stagingDir("incoming").absolutePath,
      "outgoingDir" to stagingDir("outgoing").absolutePath,
      "deviceName" to deviceName,
      "locale" to java.util.Locale.getDefault().language,
    )
  }

  // ---- Plain (non-secret) app settings ----

  private val settingsPrefs by lazy {
    reactApplicationContext.getSharedPreferences("portalgems_settings", 0)
  }

  @ReactMethod
  fun getSetting(key: String, promise: Promise) {
    promise.resolve(settingsPrefs.getString(key, null))
  }

  @ReactMethod
  fun setSetting(key: String, value: String, promise: Promise) {
    settingsPrefs.edit().putString(key, value).apply()
    promise.resolve(null)
  }

  // ---- The screen of a chat ----

  /** No screenshots, no screen recording, no preview among the recent apps. */
  @ReactMethod
  fun setScreenPrivate(on: Boolean, promise: Promise) =
    setScreenFlag(WindowManager.LayoutParams.FLAG_SECURE, on, promise)

  /**
   * Ask the keyboard to learn nothing from the text field `tag`, which has the
   * focus. React Native has no property for it. The keyboard is told again if
   * it had already started on the field without knowing.
   */
  @ReactMethod
  fun keepFromKeyboard(tag: Double, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      try {
        val view = UIManagerHelper.getUIManagerForReactTag(reactApplicationContext, tag.toInt())
          ?.resolveView(tag.toInt())
        val flag = EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        if (view is EditText && view.imeOptions and flag == 0) {
          view.imeOptions = view.imeOptions or flag
          reactApplicationContext.getSystemService(InputMethodManager::class.java)
            ?.restartInput(view)
        }
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("keyboard_failed", e.message, e)
      }
    }
  }

  private fun setScreenFlag(flag: Int, on: Boolean, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      MainActivity.setScreenFlag(reactApplicationContext.currentActivity, flag, on)
      promise.resolve(null)
    }
  }

  // ---- A chat while the app is not on screen ----

  @ReactMethod
  fun startChatService(open: String, close: String, promise: Promise) {
    try {
      ChatService.start(reactApplicationContext, open, close)
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("service_start_failed", e.message, e)
    }
  }

  @ReactMethod
  fun chatMessageArrived(text: String, promise: Promise) {
    ChatService.arrived(reactApplicationContext, text)
    promise.resolve(null)
  }

  @ReactMethod
  fun stopChatService(unread: Boolean, promise: Promise) {
    ChatService.stop(reactApplicationContext, unread)
    promise.resolve(null)
  }

  @ReactMethod
  fun chatSeen(promise: Promise) {
    ChatService.seen(reactApplicationContext)
    promise.resolve(null)
  }

  override fun initialize() {
    super.initialize()
    ChatService.onClosed = { appClosed ->
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(CHAT_CLOSED_EVENT, appClosed)
    }
  }

  override fun invalidate() {
    ChatService.onClosed = null
    waits.values.forEach { it() }
    super.invalidate()
  }

  // React Native stops setTimeout while the app is not on screen, so a chat
  // measures its time here. Each wait ends with true once it is over, or with
  // false when it was called off.
  private val waits = ConcurrentHashMap<Int, () -> Unit>()
  private val waiting = Handler(Looper.getMainLooper())

  @ReactMethod
  fun startWait(id: Double, ms: Double, promise: Promise) {
    val key = id.toInt()
    val over = Runnable { if (waits.remove(key) != null) promise.resolve(true) }
    waits[key] = {
      waiting.removeCallbacks(over)
      if (waits.remove(key) != null) promise.resolve(false)
    }
    waiting.postDelayed(over, ms.toLong())
  }

  @ReactMethod
  fun endWait(id: Double) {
    waits[id.toInt()]?.invoke()
  }

  // ---- Pairing secret storage (Android Keystore-backed) ----

  private val pairPrefs by lazy {
    val masterKey = MasterKey.Builder(reactApplicationContext)
      .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
      .build()
    EncryptedSharedPreferences.create(
      reactApplicationContext,
      "portalgems_pairs",
      masterKey,
      EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
      EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
    )
  }

  @ReactMethod
  fun getPairedDevices(promise: Promise) {
    try {
      promise.resolve(pairPrefs.getString("devices", "[]"))
    } catch (e: Exception) {
      promise.reject("pairs_read_failed", e.message, e)
    }
  }

  // commit(), not apply(): apply() answers before the list is on disk, so a
  // pairing the app has just reported as saved could be lost if the process
  // is killed straight after, and a write that fails would never be heard
  // of. commit() writes (atomically, through a backup file) before it
  // returns, and this runs on the native-modules thread, not the UI's.
  @ReactMethod
  fun setPairedDevices(json: String, promise: Promise) {
    try {
      if (!pairPrefs.edit().putString("devices", json).commit()) {
        promise.reject("pairs_write_failed", "the paired-device list could not be saved")
        return
      }
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("pairs_write_failed", e.message, e)
    }
  }

  // ---- QR scanning (zxing-android-embedded; no Play Services) ----

  @ReactMethod
  fun scanQr(promise: Promise) {
    val activity: Activity? = reactApplicationContext.currentActivity
    if (activity == null) {
      promise.reject("no_activity", "no current activity")
      return
    }
    if (scanPromise != null) {
      promise.reject("scan_in_progress", "a scan is already in progress")
      return
    }
    scanPromise = promise
    IntentIntegrator(activity)
      .setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
      .setBeepEnabled(false)
      .setOrientationLocked(true)
      .initiateScan()
  }

  // ---- Small file helpers for the pairing handshake ----

  @ReactMethod
  fun writeTextFile(dir: String, name: String, content: String, promise: Promise) {
    try {
      val file = File(dir, name)
      file.writeText(content)
      promise.resolve(file.absolutePath)
    } catch (e: Exception) {
      promise.reject("write_text_failed", e.message, e)
    }
  }

  @ReactMethod
  fun readTextFile(path: String, promise: Promise) {
    try {
      promise.resolve(File(path).readText())
    } catch (e: Exception) {
      promise.reject("read_text_failed", e.message, e)
    }
  }

  @ReactMethod
  fun deleteFile(path: String, promise: Promise) {
    try {
      File(path).delete()
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("delete_failed", e.message, e)
    }
  }

  /**
   * What is directly inside a staged directory: the top-level items of a
   * multi-file bundle the engine has just unpacked, each of which is then
   * saved under its own name. Files and directories only.
   */
  @ReactMethod
  fun listStaged(path: String, promise: Promise) {
    try {
      val entries = WritableNativeArray()
      for (child in File(path).listFiles() ?: emptyArray()) {
        if (!child.isFile && !child.isDirectory) continue
        entries.pushMap(
          WritableNativeMap().apply {
            putString("name", child.name)
            putString("path", child.absolutePath)
            putBoolean("isFolder", child.isDirectory)
          }
        )
      }
      promise.resolve(entries)
    } catch (e: Exception) {
      promise.reject("list_staged_failed", e.message, e)
    }
  }

  /**
   * Remove a staged directory and whatever is still in it - what is left of
   * a bundle once its items have been saved, including any that could not
   * be. Refuses anything outside the staging directory: this deletes recursively,
   * and a path from JavaScript is not to be trusted with that.
   */
  @ReactMethod
  fun removeStaged(path: String, promise: Promise) {
    try {
      val root = stagingRoot.canonicalFile
      val target = File(path).canonicalFile
      require(target.startsWith(root) && target != root) { "not a staged path: $path" }
      target.deleteRecursively()
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("remove_staged_failed", e.message, e)
    }
  }

  /**
   * Empty the staging directories.
   *
   * The engine removes its own partial file when a transfer fails or is
   * cancelled, but nothing runs when Android kills the process outright, and
   * whatever is left would push the next transfer of that name to `name (1)`.
   * Called once at app start, when no transfer can be in flight. Up to 1.4.9
   * both directories were in the cache; what is left there goes too.
   */
  @ReactMethod
  fun clearStaging(promise: Promise) {
    try {
      for (name in listOf("incoming", "outgoing")) {
        stagingDir(name).listFiles()?.forEach { it.deleteRecursively() }
        File(reactApplicationContext.cacheDir, name).deleteRecursively()
      }
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("clear_staging_failed", e.message, e)
    }
  }

  /**
   * A URI this app will read in order to send what it points at. Picked and
   * shared files arrive as `content://` URIs served by another app; anything
   * else - above all `file://`, which is opened with this app's own access
   * and can name its private files - is refused, and so is a provider that
   * belongs to this app itself.
   */
  private fun sendableUri(uriString: String): Uri {
    val uri = Uri.parse(uriString)
    require(uri.scheme == "content") { "not a content URI" }
    val own = reactApplicationContext.packageName
    val authority = uri.authority ?: ""
    require(authority != own && !authority.startsWith("$own.")) { "not a shared file" }
    return uri
  }

  /**
   * The file name a provider reports, reduced to a name. A provider is
   * another app and can report anything: `../../shared_prefs/x.xml` used to
   * be joined to the staging directory as it stood, which let whatever shared
   * a file into the app write one anywhere in its private storage. Path
   * separators and control characters are replaced, as `bundleEntryNames`
   * in packages/core does for several files, and a name that is empty or
   * all dots becomes `fallback`.
   */
  private fun safeLeafName(reported: String?, fallback: String): String {
    val cleaned = (reported ?: "")
      .map { c -> if (c == '/' || c == '\\' || c.code < 0x20 || c.code == 0x7f) '_' else c }
      .joinToString("")
      .trim()
    return if (cleaned.replace(".", "").isEmpty()) fallback else cleaned
  }

  @ReactMethod
  fun copyToStaging(uriString: String, promise: Promise) {
    var staged: File? = null
    try {
      val uri = sendableUri(uriString)
      val resolver = reactApplicationContext.contentResolver

      var name = "shared.bin"
      var size = -1L
      resolver.query(uri, null, null, null, null)?.use { cursor ->
        val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
        if (cursor.moveToFirst()) {
          if (nameIdx >= 0) cursor.getString(nameIdx)?.let { name = it }
          if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
        }
      }

      name = safeLeafName(name, "shared.bin")
      val outDir = stagingDir("outgoing")
      val outFile = File(outDir, name)
      // Belt and braces: whatever the name, the file is written directly
      // inside the staging directory or not at all.
      require(outFile.canonicalFile.parentFile == outDir.canonicalFile) { "bad file name" }
      resolver.openInputStream(uri).use { input ->
        requireNotNull(input) { "could not open input stream" }
        staged = outFile
        outFile.outputStream().use { output -> input.copyTo(output) }
      }

      val result = WritableNativeMap().apply {
        putString("path", outFile.absolutePath)
        putString("name", name)
        putDouble("size", if (size >= 0) size.toDouble() else outFile.length().toDouble())
      }
      promise.resolve(result)
    } catch (e: Exception) {
      staged?.delete()
      promise.reject("copy_to_staging_failed", e.message, e)
    }
  }

  @ReactMethod
  fun saveToDownloads(srcPath: String, fileName: String, promise: Promise) {
    try {
      val src = File(srcPath)
      require(src.exists()) { "source file does not exist: $srcPath" }
      promise.resolve(publishToDownloads(src, fileName))
    } catch (e: Exception) {
      promise.reject("save_to_downloads_failed", e.message, e)
    }
  }

  /** Publish `src` into the public Downloads collection; returns the final
   *  display name (MediaStore/legacy dedup may adjust it). Deletes `src`. */
  private fun publishToDownloads(src: File, fileName: String): String {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val resolver = reactApplicationContext.contentResolver
      val values = ContentValues().apply {
        put(MediaStore.Downloads.DISPLAY_NAME, fileName)
        put(MediaStore.Downloads.IS_PENDING, 1)
      }
      val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        ?: throw IllegalStateException("MediaStore insert failed")
      resolver.openOutputStream(uri).use { output ->
        requireNotNull(output) { "could not open output stream" }
        src.inputStream().use { input -> input.copyTo(output) }
      }
      values.clear()
      values.put(MediaStore.Downloads.IS_PENDING, 0)
      resolver.update(uri, values, null, null)

      // Query back the display name MediaStore actually used (it de-dupes).
      var finalName = fileName
      resolver.query(uri, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)
        ?.use { c -> if (c.moveToFirst()) c.getString(0)?.let { finalName = it } }
      src.delete()
      return finalName
    } else {
      @Suppress("DEPRECATION")
      val downloads =
        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
      downloads.mkdirs()
      var dest = File(downloads, fileName)
      var n = 1
      while (dest.exists()) {
        val dot = fileName.lastIndexOf('.')
        val stem = if (dot > 0) fileName.substring(0, dot) else fileName
        val ext = if (dot > 0) fileName.substring(dot) else ""
        dest = File(downloads, "$stem ($n)$ext")
        n++
      }
      src.inputStream().use { input -> dest.outputStream().use { input.copyTo(it) } }
      src.delete()
      return dest.name
    }
  }

  // ---- User-chosen download folder (SAF tree) ----

  @ReactMethod
  fun pickDownloadDirectory(promise: Promise) {
    val activity: Activity? = reactApplicationContext.currentActivity
    if (activity == null) {
      promise.reject("no_activity", "no current activity")
      return
    }
    if (pickDirPromise != null) {
      promise.reject("pick_in_progress", "a folder pick is already in progress")
      return
    }
    pickDirPromise = promise
    try {
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
        Intent.FLAG_GRANT_READ_URI_PERMISSION or
          Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
          Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
      )
      activity.startActivityForResult(intent, PICK_DIR_REQUEST)
    } catch (e: Exception) {
      pickDirPromise = null
      promise.reject("pick_dir_failed", e.message, e)
    }
  }

  @ReactMethod
  fun releaseDownloadDirectory(uriString: String, promise: Promise) {
    try {
      reactApplicationContext.contentResolver.releasePersistableUriPermission(
        Uri.parse(uriString),
        Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
      )
    } catch (_: Exception) {
      // already released or never granted - nothing to do
    }
    promise.resolve(null)
  }

  /** The chosen tree as a writable directory, or null when it was deleted or
   *  its permission revoked (a SAF tree cannot be recreated from here - we
   *  hold no grant on its parent - so callers fall back to Downloads). */
  private fun openTreeDir(uriString: String): DocumentFile? =
    try {
      DocumentFile.fromTreeUri(reactApplicationContext, Uri.parse(uriString))
        ?.takeIf { it.isDirectory && it.canWrite() }
    } catch (e: Exception) {
      null
    }

  /** Any occupant of the name counts as a conflict - an incoming folder
   *  collides with an existing file of that name and vice versa. Runs on a
   *  worker thread because sizing an existing folder walks its tree. */
  @ReactMethod
  fun statDownloadTarget(dirUri: String, fileName: String, promise: Promise) {
    Thread {
      try {
        val dir = openTreeDir(dirUri)
        val existing = dir?.findFile(fileName)
        val size = when {
          existing == null -> 0.0
          existing.isDirectory -> treeSize(existing).toDouble()
          else -> existing.length().toDouble()
        }
        promise.resolve(
          WritableNativeMap().apply {
            putBoolean("dirOk", dir != null)
            putBoolean("exists", existing != null)
            putDouble("size", size)
            putBoolean("isFolder", existing?.isDirectory == true)
          }
        )
      } catch (e: Exception) {
        promise.reject("stat_target_failed", e.message, e)
      }
    }.start()
  }

  @ReactMethod
  fun saveToDownloadDir(
    srcPath: String,
    dirUri: String,
    fileName: String,
    overwrite: Boolean,
    promise: Promise,
  ) {
    try {
      val src = File(srcPath)
      require(src.exists()) { "source file does not exist: $srcPath" }

      val dir = openTreeDir(dirUri)
      if (dir == null) {
        val name = publishToDownloads(src, fileName)
        promise.resolve(
          WritableNativeMap().apply {
            putString("name", name)
            putBoolean("fallback", true)
          }
        )
        return
      }

      var targetName = fileName
      val existing = dir.findFile(fileName)
      if (existing != null) {
        if (overwrite) {
          // `src` is already fully received (staged in the app cache), so the
          // user's existing file is only replaced now - a failed transfer
          // never gets this far and leaves it untouched.
          existing.delete()
        } else {
          val dot = fileName.lastIndexOf('.')
          val stem = if (dot > 0) fileName.substring(0, dot) else fileName
          val ext = if (dot > 0) fileName.substring(dot) else ""
          var n = 1
          while (dir.findFile(targetName) != null) {
            targetName = "$stem ($n)$ext"
            n++
          }
        }
      }

      // Mime from the extension, else the provider may append its own (.bin).
      val ext = targetName.substringAfterLast('.', "")
      val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.lowercase())
        ?: "application/octet-stream"
      val out = dir.createFile(mime, targetName)
        ?: throw IllegalStateException("could not create file in the chosen folder")
      reactApplicationContext.contentResolver.openOutputStream(out.uri).use { output ->
        requireNotNull(output) { "could not open output stream" }
        src.inputStream().use { input -> input.copyTo(output) }
      }
      src.delete()
      promise.resolve(
        WritableNativeMap().apply {
          putString("name", out.name ?: targetName)
          putBoolean("fallback", false)
        }
      )
    } catch (e: Exception) {
      promise.reject("save_to_dir_failed", e.message, e)
    }
  }

  /** Tells JavaScript how far the packing of an outgoing archive has got:
   *  bytes packed of the total, every half percent rather than every
   *  buffer. A file that grows while it is read is reported as the total. */
  private inner class PackProgress(private val total: Long) {
    private var next = 0L

    fun update(done: Long) {
      if (done < next) return
      next = done + maxOf(total / 200, 1L)
      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(
          PACK_PROGRESS_EVENT,
          WritableNativeMap().apply {
            putDouble("done", minOf(done, total).toDouble())
            putDouble("total", total.toDouble())
          }
        )
    }
  }

  /** What a provider says a shared file's size is, or null when it does
   *  not say. */
  private fun reportedSize(uri: Uri): Long? =
    reactApplicationContext.contentResolver.query(
      uri, arrayOf(OpenableColumns.SIZE), null, null, null
    )?.use { cursor ->
      val idx = cursor.getColumnIndex(OpenableColumns.SIZE)
      if (idx >= 0 && cursor.moveToFirst() && !cursor.isNull(idx)) cursor.getLong(idx) else null
    }

  // ---- Send-folder support ----
  //
  // Rust cannot read content:// trees, so folder sending is staged app-side:
  // pick a SAF tree, zip it into the cache in one pass (counting files and
  // bytes as we go), then hand the zip + stats to the engine, which sends a
  // protocol-v1 directory offer.

  @ReactMethod
  fun pickSendFolder(promise: Promise) {
    val activity: Activity? = reactApplicationContext.currentActivity
    if (activity == null) {
      promise.reject("no_activity", "no current activity")
      return
    }
    if (pickSendFolderPromise != null) {
      promise.reject("pick_in_progress", "a folder pick is already in progress")
      return
    }
    pickSendFolderPromise = promise
    try {
      // Read grant only, for the duration of this task - the folder is zipped
      // immediately, so no persistable permission is needed.
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      activity.startActivityForResult(intent, PICK_SEND_FOLDER_REQUEST)
    } catch (e: Exception) {
      pickSendFolderPromise = null
      promise.reject("pick_folder_failed", e.message, e)
    }
  }

  /** Zip the picked SAF tree into app storage. Entry paths are relative to the
   *  folder root (no top-level folder-name component), directories are stored
   *  so empty ones survive, and file count + total bytes are counted in the
   *  same pass. The tree is listed first and read second: the listing brings
   *  the sizes, so packing progress has a total from the start, and listing
   *  each folder once is all the walk costs. Returns { path, name,
   *  fileCount, totalBytes }. */
  @ReactMethod
  fun zipTreeToStaging(uriString: String, promise: Promise) {
    Thread {
      var staged: File? = null
      try {
        val root = DocumentFile.fromTreeUri(reactApplicationContext, Uri.parse(uriString))
          ?.takeIf { it.isDirectory }
          ?: throw IllegalStateException("folder is not readable")
        val name = root.name ?: "folder"

        val outDir = stagingDir("outgoing")
        var zipFile = File(outDir, "$name.zip")
        var n = 1
        while (zipFile.exists()) zipFile = File(outDir, "$name ($n).zip").also { n++ }
        staged = zipFile

        // Folders as "rel/" with no document to read, files as "rel".
        val entries = ArrayList<Pair<String, DocumentFile?>>()
        var expected = 0L
        fun list(dir: DocumentFile, prefix: String) {
          for (child in dir.listFiles()) {
            val childName = child.name ?: continue
            val rel = if (prefix.isEmpty()) childName else "$prefix/$childName"
            if (child.isDirectory) {
              entries.add("$rel/" to null)
              list(child, rel)
            } else if (child.isFile) {
              entries.add(rel to child)
              expected += child.length()
            }
          }
        }
        list(root, "")

        var fileCount = 0L
        var totalBytes = 0L
        val progress = PackProgress(expected)
        val resolver = reactApplicationContext.contentResolver
        java.util.zip.ZipOutputStream(zipFile.outputStream().buffered()).use { zip ->
          val buf = ByteArray(64 * 1024)
          for ((rel, doc) in entries) {
            zip.putNextEntry(java.util.zip.ZipEntry(rel))
            if (doc != null) {
              resolver.openInputStream(doc.uri).use { input ->
                requireNotNull(input) { "could not read $rel" }
                while (true) {
                  val read = input.read(buf)
                  if (read < 0) break
                  zip.write(buf, 0, read)
                  totalBytes += read
                  progress.update(totalBytes)
                }
              }
              fileCount++
            }
            zip.closeEntry()
          }
        }

        promise.resolve(
          WritableNativeMap().apply {
            putString("path", zipFile.absolutePath)
            putString("name", name)
            putDouble("fileCount", fileCount.toDouble())
            putDouble("totalBytes", totalBytes.toDouble())
          }
        )
      } catch (e: Exception) {
        staged?.delete()
        promise.reject("zip_tree_failed", e.message, e)
      }
    }.start()
  }

  /** Zip several picked or shared files into one archive in app storage - the
   *  payload of a multi-file send. `uris[i]` is stored as the top-level entry
   *  `names[i]`; the names come from JavaScript, already made distinct and
   *  free of path separators (`bundleEntryNames` in packages/core), so
   *  nothing here decides a name. Each URI is read once, straight into the
   *  zip, with no copy in between. A file that cannot be read fails the whole
   *  archive, which is then removed: a selection is sent whole or not at all.
   *  Returns { path, fileCount, totalBytes }. */
  @ReactMethod
  fun zipUrisToStaging(uris: ReadableArray, names: ReadableArray, promise: Promise) {
    Thread {
      var zipFile: File? = null
      try {
        require(uris.size() > 0) { "nothing to send" }
        require(uris.size() == names.size()) { "one name is needed per file" }

        val outDir = stagingDir("outgoing")
        var target = File(outDir, "bundle.zip")
        var n = 1
        while (target.exists()) target = File(outDir, "bundle ($n).zip").also { n++ }
        zipFile = target

        var fileCount = 0L
        var totalBytes = 0L
        // Progress only when every provider says how big its file is: a
        // total that is a guess would stall the bar or run it past the end.
        val sizes = (0 until uris.size()).map { i ->
          uris.getString(i)?.let { reportedSize(sendableUri(it)) }
        }
        val progress = if (sizes.all { it != null }) PackProgress(sizes.sumOf { it!! }) else null
        val resolver = reactApplicationContext.contentResolver
        java.util.zip.ZipOutputStream(target.outputStream().buffered()).use { zip ->
          // Photos and videos are already compressed; spend little on trying.
          zip.setLevel(java.util.zip.Deflater.BEST_SPEED)
          val buf = ByteArray(64 * 1024)
          for (i in 0 until uris.size()) {
            val uriString = uris.getString(i) ?: throw IllegalStateException("missing uri")
            val name = names.getString(i) ?: throw IllegalStateException("missing name")
            zip.putNextEntry(java.util.zip.ZipEntry(name))
            resolver.openInputStream(sendableUri(uriString)).use { input ->
              requireNotNull(input) { "could not read $name" }
              while (true) {
                val read = input.read(buf)
                if (read < 0) break
                zip.write(buf, 0, read)
                totalBytes += read
                progress?.update(totalBytes)
              }
            }
            zip.closeEntry()
            fileCount++
          }
        }

        promise.resolve(
          WritableNativeMap().apply {
            putString("path", target.absolutePath)
            putDouble("fileCount", fileCount.toDouble())
            putDouble("totalBytes", totalBytes.toDouble())
          }
        )
      } catch (e: Exception) {
        zipFile?.delete()
        promise.reject("zip_uris_failed", e.message, e)
      }
    }.start()
  }

  // ---- Receive-folder publish paths ----

  /** Recursive size of a SAF tree (for the conflict prompt). */
  private fun treeSize(dir: DocumentFile): Long {
    var total = 0L
    for (child in dir.listFiles()) {
      total += if (child.isDirectory) treeSize(child) else child.length()
    }
    return total
  }

  private fun mimeFor(name: String): String {
    val ext = name.substringAfterLast('.', "")
    return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.lowercase())
      ?: "application/octet-stream"
  }

  /** Publish a received folder tree into public Downloads. On Q+ each file is
   *  inserted with RELATIVE_PATH Download/<folder>/<subdirs>; MediaStore has
   *  no directory objects, so empty subfolders are dropped and a same-named
   *  folder is merged into (its files are de-duped individually by the
   *  system, like plain file receives). Deletes `srcDir`. */
  private fun publishFolderToDownloads(srcDir: File, folderName: String): String {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val resolver = reactApplicationContext.contentResolver
      srcDir.walkTopDown().filter { it.isFile }.forEach { file ->
        val rel = file.parentFile!!.relativeTo(srcDir).path
        val relativePath =
          if (rel.isEmpty()) "${Environment.DIRECTORY_DOWNLOADS}/$folderName"
          else "${Environment.DIRECTORY_DOWNLOADS}/$folderName/$rel"
        val values = ContentValues().apply {
          put(MediaStore.Downloads.DISPLAY_NAME, file.name)
          put(MediaStore.Downloads.RELATIVE_PATH, relativePath)
          put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
          ?: throw IllegalStateException("MediaStore insert failed for ${file.name}")
        resolver.openOutputStream(uri).use { output ->
          requireNotNull(output) { "could not open output stream" }
          file.inputStream().use { input -> input.copyTo(output) }
        }
        values.clear()
        values.put(MediaStore.Downloads.IS_PENDING, 0)
        resolver.update(uri, values, null, null)
      }
      srcDir.deleteRecursively()
      return folderName
    } else {
      @Suppress("DEPRECATION")
      val downloads =
        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
      downloads.mkdirs()
      var dest = File(downloads, folderName)
      var n = 1
      while (dest.exists()) dest = File(downloads, "$folderName ($n)").also { n++ }
      srcDir.copyRecursively(dest)
      srcDir.deleteRecursively()
      return dest.name
    }
  }

  @ReactMethod
  fun saveFolderToDownloads(srcDirPath: String, folderName: String, promise: Promise) {
    Thread {
      try {
        val src = File(srcDirPath)
        require(src.isDirectory) { "source folder does not exist: $srcDirPath" }
        promise.resolve(publishFolderToDownloads(src, folderName))
      } catch (e: Exception) {
        promise.reject("save_folder_failed", e.message, e)
      }
    }.start()
  }

  @ReactMethod
  fun saveFolderToDownloadDir(
    srcDirPath: String,
    dirUri: String,
    folderName: String,
    overwrite: Boolean,
    promise: Promise,
  ) {
    Thread {
      try {
        val src = File(srcDirPath)
        require(src.isDirectory) { "source folder does not exist: $srcDirPath" }

        val dir = openTreeDir(dirUri)
        if (dir == null) {
          val name = publishFolderToDownloads(src, folderName)
          promise.resolve(
            WritableNativeMap().apply {
              putString("name", name)
              putBoolean("fallback", true)
            }
          )
          return@Thread
        }

        var targetName = folderName
        val existing = dir.findFile(folderName)
        if (existing != null) {
          if (overwrite) {
            // `src` is already fully received (staged in the app cache), so
            // the existing folder is only replaced now; a failed transfer
            // never gets this far and leaves it untouched.
            existing.delete()
          } else {
            var n = 1
            while (dir.findFile(targetName) != null) {
              targetName = "$folderName ($n)"
              n++
            }
          }
        }

        val destRoot = dir.createDirectory(targetName)
          ?: throw IllegalStateException("could not create folder in the chosen folder")
        val resolver = reactApplicationContext.contentResolver
        fun copyInto(from: File, into: DocumentFile) {
          for (child in from.listFiles() ?: emptyArray()) {
            if (child.isDirectory) {
              val sub = into.createDirectory(child.name)
                ?: throw IllegalStateException("could not create ${child.name}")
              copyInto(child, sub)
            } else {
              val out = into.createFile(mimeFor(child.name), child.name)
                ?: throw IllegalStateException("could not create ${child.name}")
              resolver.openOutputStream(out.uri).use { output ->
                requireNotNull(output) { "could not open output stream" }
                child.inputStream().use { input -> input.copyTo(output) }
              }
            }
          }
        }
        copyInto(src, destRoot)
        src.deleteRecursively()
        promise.resolve(
          WritableNativeMap().apply {
            putString("name", destRoot.name ?: targetName)
            putBoolean("fallback", false)
          }
        )
      } catch (e: Exception) {
        promise.reject("save_folder_failed", e.message, e)
      }
    }.start()
  }

  @ReactMethod
  fun consumePendingShare(promise: Promise) {
    // What was shared into the app since this was last asked: each file's
    // URI and the name its source gives it, in the order they were shared.
    // An empty list when there is nothing. The names are only reported here;
    // making them safe and distinct is `bundleEntryNames` in packages/core.
    val uris = MainActivity.pendingShareUris
    MainActivity.pendingShareUris = emptyList()
    val shared = WritableNativeArray()
    val resolver = reactApplicationContext.contentResolver
    for (uriString in uris) {
      var name: String? = null
      try {
        resolver.query(Uri.parse(uriString), null, null, null, null)?.use { cursor ->
          val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (nameIdx >= 0 && cursor.moveToFirst()) name = cursor.getString(nameIdx)
        }
      } catch (_: Exception) {
        // A source that will not say what the file is called still gets its
        // file sent, under a name of ours.
      }
      val reported = name
      shared.pushMap(
        WritableNativeMap().apply {
          putString("uri", uriString)
          if (reported != null) putString("name", reported) else putNull("name")
        }
      )
    }
    promise.resolve(shared)
  }

  @ReactMethod
  fun startTransferService(title: String, promise: Promise) {
    try {
      TransferService.hold(reactApplicationContext, title)
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("service_start_failed", e.message, e)
    }
  }

  private var nextFinishedId = FIRST_FINISHED_ID

  /**
   * A transfer finished or failed while the app was not on screen. Its own
   * channel, so it can be silenced apart from the ongoing "File transfers"
   * one, and no actions: tapping opens the app and nothing else. Without the
   * notification permission this does nothing, quietly - a transfer must
   * never fail over being unable to announce itself.
   */
  @ReactMethod
  fun notifyFinished(title: String, body: String, promise: Promise) {
    try {
      val ctx = reactApplicationContext
      val manager = NotificationManagerCompat.from(ctx)
      if (!manager.areNotificationsEnabled()) {
        promise.resolve(null)
        return
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(
          NotificationChannel(
            FINISHED_CHANNEL_ID,
            "Transfer updates",
            NotificationManager.IMPORTANCE_DEFAULT
          )
        )
      }
      val launchIntent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
      val contentIntent = PendingIntent.getActivity(
        ctx, 0, launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
      val notification = NotificationCompat.Builder(ctx, FINISHED_CHANNEL_ID)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setSmallIcon(android.R.drawable.stat_sys_download_done)
        .setAutoCancel(true)
        .setContentIntent(contentIntent)
        .build()
      manager.notify(nextFinishedId++, notification)
      promise.resolve(null)
    } catch (e: Exception) {
      // SecurityException included: the permission can be withdrawn between
      // the check above and the call.
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun stopTransferService(promise: Promise) {
    try {
      TransferService.release(reactApplicationContext)
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("service_stop_failed", e.message, e)
    }
  }
}
