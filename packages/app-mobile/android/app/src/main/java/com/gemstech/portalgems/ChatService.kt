package com.gemstech.portalgems

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * Foreground service held while a chat goes on although the app is not on
 * screen, so that Android keeps the app running and connected. It keeps the
 * processor awake too: the chat asks the server for messages every half
 * minute. When to hold it is decided in `KeptChat` in @portalgems/core, which
 * lets go of it after an hour without a message.
 *
 * Its one notification says that a chat is open, or that a message has come.
 * Whose, and what it says, is never in it.
 */
class ChatService : Service() {

  private var awake: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_CLOSE) {
      onClosed?.invoke(false)
      return START_NOT_STICKY
    }
    val notification = build(this, ongoing = true)
    when {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE ->
        startForeground(
          NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
        )
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ->
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      else -> startForeground(NOTIFICATION_ID, notification)
    }
    if (awake == null) {
      awake = getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PortalGems:chat")
        .apply { acquire() }
    }
    started(this)
    return START_NOT_STICKY
  }

  /** The app was swiped away. Android spares its process for this service. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    onClosed?.invoke(true)
    stop(this, false)
  }

  override fun onDestroy() {
    awake?.release()
    awake = null
    super.onDestroy()
  }

  companion object {
    private const val CHANNEL_ID = "chat"
    // TransferService holds 4242, and finished transfers count from 5000.
    private const val NOTIFICATION_ID = 4243
    private const val ACTION_CLOSE = "com.gemstech.portalgems.CLOSE_CHAT"

    /**
     * The chat was closed from outside the app's own screen: with the
     * notification's button, or, if true, by swiping the app away.
     */
    @Volatile var onClosed: ((Boolean) -> Unit)? = null

    // What the notification says, in the language of the app.
    private var openText = ""
    private var closeText = ""
    private var newText: String? = null

    // As in TransferService: a service that was asked for has to reach the
    // foreground before it may be stopped, or Android kills the app.
    private var wanted = false
    private var starting = 0

    @Synchronized
    fun start(context: Context, open: String, close: String) {
      openText = open
      closeText = close
      newText = null
      val intent = Intent(context, ChatService::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
      wanted = true
      starting++
    }

    /** A message has come. Makes a sound, as far as the user's settings go. */
    @Synchronized
    fun arrived(context: Context, text: String) {
      if (!wanted) return
      newText = text
      post(context, build(context, ongoing = true))
    }

    /** `keep`: go on saying that a message has come. */
    @Synchronized
    fun stop(context: Context, keep: Boolean) {
      wanted = false
      if (starting == 0) context.stopService(Intent(context, ChatService::class.java))
      // Stopping takes the notification along, now or a moment later; under
      // another number this one stays.
      val manager = NotificationManagerCompat.from(context)
      if (keep && newText != null) {
        post(context, build(context, ongoing = false, silent = true), NOTIFICATION_ID + 1)
      } else {
        manager.cancel(NOTIFICATION_ID + 1)
      }
      newText = null
    }

    /** The user is back and sees for themselves. */
    fun seen(context: Context) =
      NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID + 1)

    @Synchronized
    private fun started(service: ChatService) {
      if (starting > 0) starting--
      if (!wanted && starting == 0) service.stopSelf()
    }

    private fun post(context: Context, notification: Notification, id: Int = NOTIFICATION_ID) {
      try {
        NotificationManagerCompat.from(context).notify(id, notification)
      } catch (e: SecurityException) {
        // Without the permission to notify the chat goes on unannounced.
      }
    }

    private fun build(
      context: Context,
      ongoing: Boolean,
      silent: Boolean = newText == null,
    ): Notification {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
          NotificationChannel(CHANNEL_ID, "Chat", NotificationManager.IMPORTANCE_DEFAULT)
        )
      }
      val immutable = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val builder = NotificationCompat.Builder(context, CHANNEL_ID)
        .setContentTitle(newText ?: openText)
        .setSmallIcon(android.R.drawable.stat_notify_chat)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setDefaults(NotificationCompat.DEFAULT_ALL)
        .setSilent(silent)
        .setOngoing(ongoing)
        .setAutoCancel(!ongoing)
        .setContentIntent(
          PendingIntent.getActivity(
            context, 0, context.packageManager.getLaunchIntentForPackage(context.packageName), immutable
          )
        )
      if (ongoing) {
        // Otherwise Android may hold the notification back for ten seconds.
        builder.setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        builder.addAction(
          0, closeText,
          PendingIntent.getService(
            context, 0,
            Intent(context, ChatService::class.java).setAction(ACTION_CLOSE), immutable
          )
        )
      }
      return builder.build()
    }
  }
}
