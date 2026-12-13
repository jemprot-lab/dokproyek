package com.kontraktor.dokproyek.uploader.services

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.app.NotificationCompat
import com.kontraktor.dokproyek.uploader.ui.LoginActivity
import com.kontraktor.dokproyek.uploader.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class UploadForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "dokproyek_upload_channel"
        const val CHANNEL_DONE_ID = "dokproyek_upload_done_channel"
        const val NOTIF_ID = 1001
        const val NOTIF_DONE_ID = 1002
        const val PREFS_UPLOAD_STATE = "dokproyek_upload_state"
        const val KEY_IS_UPLOADING = "is_uploading"
        const val KEY_STATUS_MSG = "status_msg"
        const val KEY_PERCENT = "percent"
        const val KEY_PENDING_DONE_MSG = "pending_done_msg"
        const val KEY_PENDING_DONE_ERR = "pending_done_err"
        const val KEY_PENDING_FAILED_URIS = "pending_failed_uris"
        const val KEY_PENDING_REVOKED = "pending_revoked"
        const val KEY_PENDING_QUOTA_MSG = "pending_quota_msg"
        const val PREFS_OFFLINE_QUEUE = "dokproyek_offline_queue"
        const val KEY_OFFLINE_URIS = "offline_uris"
        const val KEY_OFFLINE_PROJECT = "offline_project"
        const val KEY_OFFLINE_SUBFOLDER = "offline_subfolder"
        const val ACTION_PROGRESS = "com.kontraktor.dokproyek.UPLOAD_PROGRESS"
        const val ACTION_REVOKED = "com.kontraktor.dokproyek.TOKEN_REVOKED"
        const val ACTION_QUOTA_BLOCKED = "com.kontraktor.dokproyek.QUOTA_BLOCKED"
        const val EXTRA_URIS = "extra_uris"
        const val EXTRA_PROJECT = "extra_project"
        const val EXTRA_SUBFOLDER = "extra_subfolder"
        const val EXTRA_TOKEN = "extra_token"
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var wakeLock: PowerManager.WakeLock? = null
    @Volatile
    private var isRunning = false
    private var lastNotifUpdateMs = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val uriStrings = intent?.getStringArrayListExtra(EXTRA_URIS) ?: arrayListOf()
        val projectName = intent?.getStringExtra(EXTRA_PROJECT) ?: ""
        val subFolderName = intent?.getStringExtra(EXTRA_SUBFOLDER) ?: ""
        val authToken = intent?.getStringExtra(EXTRA_TOKEN) ?: ""

        val initialNotif = buildProgressNotif("Menyiapkan ${uriStrings.size} foto...", 0, 100)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, initialNotif.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIF_ID, initialNotif.build())
        }

        if (uriStrings.isEmpty() || projectName.isEmpty() || authToken.isEmpty()) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        if (isRunning) {
            return START_NOT_STICKY
        }
        isRunning = true

        saveActiveState("Menyiapkan ${uriStrings.size} foto...", 0, isUploading = true)

        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DokProyek::UploadWakeLock").apply {
            acquire(30 * 60 * 1000L)
        }

        serviceScope.launch {
            try {
                var successCount = 0
                var skippedCount = 0
                var failedCount = 0
                val networkFailedUris = arrayListOf<String>()
                val serverFailedUris = arrayListOf<String>()
                var lastServerError: String? = null
                val total = uriStrings.size

                for (i in uriStrings.indices) {
                    val uri = Uri.parse(uriStrings[i])
                    val startPct = ((i * 100) / total).coerceIn(1, 99)
                    val humanText = "⏳ Foto ${i + 1}/$total ($startPct%) • Layar boleh dikunci"
                    updateNotificationThrottled(humanText, startPct, 100, force = true)
                    saveActiveState(humanText, startPct, isUploading = true)
                    broadcastStatus(humanText, i, total, startPct, isDone = false, hasNetworkError = false)

                    var attempt = 0
                    var uploaded = false
                    var rejectedByServer = false
                    while (attempt < 3 && !uploaded) {
                        try {
                            val res = RawFileStreamer.uploadSinglePhoto(
                                applicationContext,
                                authToken,
                                projectName,
                                subFolderName,
                                uri
                            ) { filePct ->
                                val overallPct = ((i * 100 + filePct) / total).coerceIn(1, 99)
                                val pctText = if (filePct >= 90) {
                                    "⏳ Foto ${i + 1}/$total ($overallPct%) • Menyimpan ke Cloud..."
                                } else {
                                    "⏳ Foto ${i + 1}/$total ($overallPct%) • Mengirim..."
                                }
                                updateNotificationThrottled(pctText, overallPct, 100, force = filePct >= 90)
                                saveActiveState(pctText, overallPct, isUploading = true)
                                broadcastStatus(pctText, i, total, overallPct, isDone = false, hasNetworkError = false)
                            }
                            val status = res.optString("status")
                            val code = res.optString("code")

                            if (code == "TOKEN_REVOKED" || code == "UNAUTHORIZED") {
                                getSharedPreferences(LoginActivity.PREFS_NAME, Context.MODE_PRIVATE)
                                    .edit().clear().apply()
                                getSharedPreferences(PREFS_UPLOAD_STATE, Context.MODE_PRIVATE).edit()
                                    .putBoolean(KEY_IS_UPLOADING, false)
                                    .putBoolean(KEY_PENDING_REVOKED, true)
                                    .remove(KEY_PENDING_DONE_MSG)
                                    .apply()
                                showResultNotification("🔒 Akses Ditutup", "Akses HP ini sudah ditutup Admin.")
                                sendBroadcast(Intent(ACTION_REVOKED).setPackage(packageName))
                                stopForeground(STOP_FOREGROUND_REMOVE)
                                stopSelf()
                                return@launch
                            }

                            if (code == "QUOTA_EXCEEDED" || code == "SUBSCRIPTION_SUSPENDED") {
                                val errMsg = res.optString("message", "🚫 Penyimpanan kantor sudah penuh. Hubungi Admin.")
                                getSharedPreferences(PREFS_UPLOAD_STATE, Context.MODE_PRIVATE).edit()
                                    .putBoolean(KEY_IS_UPLOADING, false)
                                    .putString(KEY_PENDING_QUOTA_MSG, errMsg)
                                    .remove(KEY_PENDING_DONE_MSG)
                                    .apply()
                                sendBroadcast(Intent(ACTION_QUOTA_BLOCKED).setPackage(packageName).putExtra("message", errMsg))
                                showResultNotification("⚠️ Upload Dihentikan", errMsg)
                                stopForeground(STOP_FOREGROUND_REMOVE)
                                stopSelf()
                                return@launch
                            }

                            if (status == "success") {
                                successCount++
                                uploaded = true
                                cleanupManagedTempFile(uri)
                            } else if (status == "skipped_duplicate") {
                                skippedCount++
                                uploaded = true
                                cleanupManagedTempFile(uri)
                            } else if (status == "error") {
                                lastServerError = res.optString("message").takeIf { it.isNotBlank() }
                                    ?: "Server menolak upload ($code)."
                                rejectedByServer = true
                                break
                            } else {
                                attempt++
                                delay(2000L * attempt)
                            }
                        } catch (e: Exception) {
                            attempt++
                            delay(3000L * attempt)
                        }
                    }
                    if (!uploaded) {
                        failedCount++
                        if (rejectedByServer) {
                            serverFailedUris.add(uriStrings[i])
                        } else {
                            val cached = RawFileStreamer.copyUriToOfflineCache(applicationContext, uri)
                            networkFailedUris.add((cached ?: uri).toString())
                        }
                    }
                }

                val allFailedUris = ArrayList<String>(networkFailedUris.size + serverFailedUris.size).apply {
                    addAll(networkFailedUris)
                    addAll(serverFailedUris)
                }

                if (networkFailedUris.isNotEmpty()) {
                    saveOfflineQueue(projectName, subFolderName, networkFailedUris)
                } else if (failedCount == 0) {
                    clearOfflineQueue()
                }

                val finalMsg = if (failedCount == 0) {
                    "✅ Beres! $successCount foto masuk ke $projectName" +
                        if (skippedCount > 0) " ($skippedCount foto sudah pernah dikirim)" else ""
                } else if (!lastServerError.isNullOrBlank() && networkFailedUris.isEmpty()) {
                    "⚠️ Gagal ($failedCount foto): $lastServerError"
                } else if (!lastServerError.isNullOrBlank()) {
                    "⚠️ ${networkFailedUris.size} foto disimpan offline, ${serverFailedUris.size} ditolak server: $lastServerError"
                } else {
                    "⚠️ Sinyal lemah. ${networkFailedUris.size} foto disimpan di antrean offline."
                }

                saveDoneState(finalMsg, hasErr = failedCount > 0, failedUris = allFailedUris)
                broadcastStatus(
                    finalMsg,
                    total,
                    total,
                    100,
                    isDone = true,
                    hasNetworkError = failedCount > 0,
                    failedUris = allFailedUris
                )
                vibrateShort()
                stopForeground(STOP_FOREGROUND_REMOVE)
                (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(NOTIF_ID)
                showResultNotification(
                    if (failedCount == 0) "✅ Upload Selesai" else "⚠️ Upload Belum Selesai",
                    finalMsg
                )
                stopSelf()
            } finally {
                isRunning = false
            }
        }

        return START_NOT_STICKY
    }

    private fun cleanupManagedTempFile(uri: Uri) {
        try {
            val offlineDir = java.io.File(filesDir, "offline_queue").absolutePath
            val picDir = getExternalFilesDir(android.os.Environment.DIRECTORY_PICTURES)?.absolutePath
            if (uri.scheme == "file") {
                val p = uri.path ?: return
                if (p.startsWith(offlineDir) || (picDir != null && p.startsWith(picDir))) {
                    java.io.File(p).delete()
                }
            } else if (uri.authority == "$packageName.fileprovider" && picDir != null) {
                val seg = uri.lastPathSegment ?: return
                if (seg.startsWith("PROYEK_")) {
                    java.io.File(picDir, seg).delete()
                }
            }
        } catch (_: Exception) {}
    }

    private fun updateNotificationThrottled(text: String, progress: Int, max: Int, force: Boolean = false) {
        val now = System.currentTimeMillis()
        if (!force && now - lastNotifUpdateMs < 450L) return
        lastNotifUpdateMs = now
        updateNotification(text, progress, max)
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val mgr = getSystemService(NotificationManager::class.java)
            mgr.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Progres Upload Foto", NotificationManager.IMPORTANCE_LOW)
            )
            mgr.createNotificationChannel(
                NotificationChannel(CHANNEL_DONE_ID, "Notifikasi Upload Selesai", NotificationManager.IMPORTANCE_DEFAULT)
            )
        }
    }

    private fun buildProgressNotif(text: String, progress: Int, max: Int): NotificationCompat.Builder {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Kirim Foto Proyek")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentIntent(openIntent)
            .setOngoing(progress < max)
            .setOnlyAlertOnce(true)
            .setProgress(max, progress, false)
    }

    private fun showResultNotification(title: String, msg: String) {
        val openIntent = PendingIntent.getActivity(
            this,
            1,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notif = NotificationCompat.Builder(this, CHANNEL_DONE_ID)
            .setContentTitle(title)
            .setContentText(msg)
            .setStyle(NotificationCompat.BigTextStyle().bigText(msg))
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setContentIntent(openIntent)
            .setAutoCancel(true)
            .build()
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIF_DONE_ID, notif)
    }

    private fun updateNotification(text: String, progress: Int, max: Int) {
        val mgr = getSystemService(NotificationManager::class.java)
        mgr.notify(NOTIF_ID, buildProgressNotif(text, progress, max).build())
    }

    private fun saveActiveState(msg: String, percent: Int, isUploading: Boolean) {
        getSharedPreferences(PREFS_UPLOAD_STATE, Context.MODE_PRIVATE).edit()
            .putBoolean(KEY_IS_UPLOADING, isUploading)
            .putString(KEY_STATUS_MSG, msg)
            .putInt(KEY_PERCENT, percent)
            .remove(KEY_PENDING_DONE_MSG)
            .apply()
    }

    private fun saveDoneState(msg: String, hasErr: Boolean, failedUris: List<String> = emptyList()) {
        getSharedPreferences(PREFS_UPLOAD_STATE, Context.MODE_PRIVATE).edit()
            .putBoolean(KEY_IS_UPLOADING, false)
            .putString(KEY_PENDING_DONE_MSG, msg)
            .putBoolean(KEY_PENDING_DONE_ERR, hasErr)
            .putString(KEY_PENDING_FAILED_URIS, failedUris.joinToString("\n"))
            .remove(KEY_PENDING_REVOKED)
            .remove(KEY_PENDING_QUOTA_MSG)
            .apply()
    }

    private fun clearActiveState() {
        getSharedPreferences(PREFS_UPLOAD_STATE, Context.MODE_PRIVATE).edit().clear().apply()
    }

    private fun saveOfflineQueue(project: String, subFolder: String, uris: List<String>) {
        getSharedPreferences(PREFS_OFFLINE_QUEUE, Context.MODE_PRIVATE).edit()
            .putString(KEY_OFFLINE_PROJECT, project)
            .putString(KEY_OFFLINE_SUBFOLDER, subFolder)
            .putString(KEY_OFFLINE_URIS, uris.joinToString("\n"))
            .apply()
    }

    private fun clearOfflineQueue() {
        getSharedPreferences(PREFS_OFFLINE_QUEUE, Context.MODE_PRIVATE).edit().clear().apply()
    }

    private fun broadcastStatus(
        msg: String,
        current: Int,
        total: Int,
        percent: Int,
        isDone: Boolean,
        hasNetworkError: Boolean,
        failedUris: ArrayList<String>? = null
    ) {
        val intent = Intent(ACTION_PROGRESS).setPackage(packageName).apply {
            putExtra("message", msg)
            putExtra("current", current)
            putExtra("total", total)
            putExtra("percent", percent)
            putExtra("isDone", isDone)
            putExtra("hasNetworkError", hasNetworkError)
            if (failedUris != null) {
                putStringArrayListExtra("failedUris", failedUris)
            }
        }
        sendBroadcast(intent)
    }

    @Suppress("DEPRECATION")
    private fun vibrateShort() {
        val vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createOneShot(250, VibrationEffect.DEFAULT_AMPLITUDE))
        } else {
            vibrator.vibrate(250)
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        wakeLock?.let { if (it.isHeld) it.release() }
        serviceScope.cancel()
    }
}
