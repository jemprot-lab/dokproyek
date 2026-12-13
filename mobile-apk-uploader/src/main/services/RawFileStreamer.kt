package com.kontraktor.dokproyek.uploader.services

import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import com.kontraktor.dokproyek.uploader.ui.components.ExifBadge
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import org.json.JSONObject
import java.util.concurrent.TimeUnit

object RawFileStreamer {
    // URL Default Deployment Google Apps Script (/exec)
    const val DEFAULT_GAS_URL = "https://script.google.com/macros/s/AKfycbwLnNIv3_3vR-1vq0qejIcUlKcEF7xVKW9prFE7_4fyCJd29vyLNS1X8UfqkFd7nCtm/exec"
    private const val PREFS_NAME = "dokproyek_prefs"
    private const val KEY_GAS_URL = "gas_api_url"

    val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .build()

    fun getGasUrl(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val saved = prefs.getString(KEY_GAS_URL, null)?.trim()
        return if (!saved.isNullOrEmpty()) saved else DEFAULT_GAS_URL
    }

    fun saveGasUrl(context: Context, url: String) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val trimmed = url.trim()
        if (trimmed.isEmpty()) {
            prefs.edit().remove(KEY_GAS_URL).apply()
        } else {
            prefs.edit().putString(KEY_GAS_URL, trimmed).apply()
        }
    }

    fun getFileNameAndSize(context: Context, uri: Uri): Pair<String, Long> {
        var name = "IMG_${System.currentTimeMillis()}.jpg"
        var size = 0L
        if (uri.scheme == "file") {
            val f = uri.path?.let { java.io.File(it) }
            if (f != null && f.exists()) {
                return Pair(f.name, f.length())
            }
        }
        try {
            context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (cursor.moveToFirst()) {
                    if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: name
                    if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
                }
            }
        } catch (_: Exception) {
            uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() }?.let { name = it }
        }
        return Pair(name, size)
    }

    fun copyUriToOfflineCache(context: Context, uri: Uri): Uri? {
        return try {
            val offlineDir = java.io.File(context.filesDir, "offline_queue").apply { mkdirs() }
            if (uri.scheme == "file" && uri.path?.startsWith(offlineDir.absolutePath) == true) {
                val existing = java.io.File(uri.path!!)
                if (existing.exists()) return uri
            }
            val (origName, _) = getFileNameAndSize(context, uri)
            val safeName = origName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            val destFile = java.io.File(offlineDir, "${System.currentTimeMillis()}_$safeName")
            val input = try {
                val origUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && uri.authority?.contains("media") == true) {
                    MediaStore.setRequireOriginal(uri)
                } else {
                    uri
                }
                context.contentResolver.openInputStream(origUri)
            } catch (_: Exception) {
                null
            } ?: context.contentResolver.openInputStream(uri) ?: return null

            input.use { src ->
                destFile.outputStream().use { dst -> src.copyTo(dst) }
            }
            Uri.fromFile(destFile)
        } catch (_: Exception) {
            null
        }
    }

    fun uploadSinglePhoto(
        context: Context,
        authToken: String,
        projectName: String,
        subFolderName: String,
        uri: Uri,
        onProgress: ((Int) -> Unit)? = null
    ): JSONObject {
        val (fileName, fileSize) = getFileNameAndSize(context, uri)
        val mimeType = context.contentResolver.getType(uri) ?: "image/jpeg"
        val exif = ExifBadge.inspect(context, uri)

        val rawBytes = try {
            val originalUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                MediaStore.setRequireOriginal(uri)
            } else {
                uri
            }
            context.contentResolver.openInputStream(originalUri)?.use { it.readBytes() }
        } catch (_: Exception) {
            null
        } ?: context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
            ?: throw IllegalStateException("Gagal membaca file foto asli.")
        val base64Data = Base64.encodeToString(rawBytes, Base64.NO_WRAP)

        val exifJson = JSONObject().apply {
            put("hasGps", exif.hasGps)
            if (exif.lat != null) put("lat", exif.lat)
            if (exif.lng != null) put("lng", exif.lng)
            put("dateTimeOriginal", exif.dateTimeOriginal ?: "")
        }

        val payload = JSONObject().apply {
            put("action", "UPLOAD_PHOTO_RAW")
            put("authToken", authToken)
            put("projectName", projectName)
            put("subFolderName", subFolderName)
            put("fileName", fileName)
            put("fileSize", rawBytes.size.toLong())
            put("mimeType", mimeType)
            put("exifSummary", exifJson)
            put("base64Data", base64Data)
        }

        val payloadBytes = payload.toString().toByteArray(Charsets.UTF_8)
        val mediaType = "text/plain;charset=utf-8".toMediaType()
        val body = object : RequestBody() {
            override fun contentType() = mediaType
            override fun contentLength() = payloadBytes.size.toLong()
            override fun writeTo(sink: BufferedSink) {
                val total = payloadBytes.size.toLong().coerceAtLeast(1L)
                var offset = 0
                val chunkSize = 8192
                var lastPct = -1
                while (offset < payloadBytes.size) {
                    val count = minOf(chunkSize, payloadBytes.size - offset)
                    sink.write(payloadBytes, offset, count)
                    offset += count
                    val pct = ((offset * 85L) / total).toInt().coerceIn(1, 85)
                    if (pct != lastPct && (pct - lastPct >= 3 || pct == 85)) {
                        lastPct = pct
                        onProgress?.invoke(pct)
                    }
                }
                onProgress?.invoke(90)
            }
        }
        val request = Request.Builder().url(getGasUrl(context)).post(body).build()

        httpClient.newCall(request).execute().use { response ->
            val respText = response.body?.string() ?: ""
            if (!response.isSuccessful) {
                throw java.io.IOException("Server HTTP ${response.code}")
            }
            val parsed = try {
                JSONObject(respText)
            } catch (_: Exception) {
                throw java.io.IOException("Respons server bukan JSON valid (HTTP ${response.code})")
            }
            onProgress?.invoke(100)
            return parsed
        }
    }
}
