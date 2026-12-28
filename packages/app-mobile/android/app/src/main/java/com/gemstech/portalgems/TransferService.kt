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
import androidx.core.app.NotificationCompat

/**
 * Foreground service held only while a transfer is running, so Android does
 * not kill the connection when the screen turns off. This is not background
 * operation: the app must be open, and the service stops with the transfer.
 */
class TransferService : Service() {

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra("title") ?: "Transferring…"
    val notification = buildNotification(title)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    started(this)
    return START_NOT_STICKY
  }

  private fun buildNotification(title: String): Notification {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        CHANNEL_ID,
        "File transfers",
        NotificationManager.IMPORTANCE_LOW
      )
      getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
    val contentIntent = PendingIntent.getActivity(
      this, 0, launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle(title)
      .setSmallIcon(android.R.drawable.stat_sys_upload)
      .setOngoing(true)
      .setContentIntent(contentIntent)
      .build()
  }

  companion object {
    private const val CHANNEL_ID = "transfers"
    private const val NOTIFICATION_ID = 4242

    // Android kills the app if a service asked for with
    // startForegroundService() is stopped before it has called
    // startForeground(). A transfer that fails at once used to do exactly
    // that, on a phone slow enough to start the service. So a stop that
    // arrives while a start is still on its way waits for it: the service
    // goes to the foreground first and then ends itself.
    //
    // `transfers` counts what is running, since a file still being saved can
    // overlap the next transfer; `starting` counts the starts Android has
    // accepted and not delivered yet.
    private var transfers = 0
    private var starting = 0

    /** A transfer begins. Every call is paired with one `release`. */
    @Synchronized
    fun hold(context: Context, title: String) {
      transfers++
      val intent = Intent(context, TransferService::class.java).putExtra("title", title)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
      starting++
    }

    /** A transfer ended, well or badly. */
    @Synchronized
    fun release(context: Context) {
      if (transfers > 0) transfers--
      if (transfers == 0 && starting == 0) {
        context.stopService(Intent(context, TransferService::class.java))
      }
    }

    @Synchronized
    private fun started(service: TransferService) {
      if (starting > 0) starting--
      if (transfers == 0 && starting == 0) service.stopSelf()
    }
  }
}
