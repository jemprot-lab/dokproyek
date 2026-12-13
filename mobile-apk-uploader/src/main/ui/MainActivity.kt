package com.kontraktor.dokproyek.uploader.ui

import android.Manifest
import android.app.DatePickerDialog
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.widget.ArrayAdapter
import android.widget.AutoCompleteTextView
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.exifinterface.media.ExifInterface
import androidx.lifecycle.lifecycleScope
import com.kontraktor.dokproyek.uploader.services.RawFileStreamer
import com.kontraktor.dokproyek.uploader.services.UploadForegroundService
import com.kontraktor.dokproyek.uploader.ui.components.ExifBadge
import com.kontraktor.dokproyek.uploader.ui.components.ExifInspectionResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

class MainActivity : AppCompatActivity() {

    private val selectedUris = arrayListOf<Uri>()
    private val allActiveProjects = mutableListOf<String>()
    private val projectSuggestions = mutableListOf<String>()
    private lateinit var projectAdapter: ArrayAdapter<String>
    private lateinit var authToken: String
    private var username: String = ""

    private lateinit var actvProject: AutoCompleteTextView
    private lateinit var btnCreateProject: Button
    private lateinit var etDate: EditText
    private lateinit var etNote: EditText
    private lateinit var tvPathBanner: TextView
    private lateinit var btnPickGallery: Button
    private lateinit var tvPhotoSummary: TextView
    private lateinit var previewContainer: LinearLayout
    private lateinit var uploadStatusRow: LinearLayout
    private lateinit var spinnerUpload: ProgressBar
    private lateinit var progressUpload: ProgressBar
    private lateinit var tvUploadStatus: TextView
    private lateinit var tvStorageBanner: TextView
    private lateinit var btnRetryBox: Button
    private lateinit var btnUpload: Button
    private var pendingCameraUri: Uri? = null
    private var pendingCameraFile: java.io.File? = null
    private var lastCameraLocation: Location? = null
    private var activeLocationListener: LocationListener? = null
    private val locationTimeoutHandler = Handler(Looper.getMainLooper())
    private val locationTimeoutRunnable = Runnable { stopLocationWarmUp() }
    private var isStorageBlocked: Boolean = false
    private var refreshUiJob: Job? = null
    private val thumbCache = LinkedHashMap<String, Bitmap?>(32, 0.75f, true)
    private val metaCache = HashMap<String, Pair<String, ExifInspectionResult>>()

    private val cameraLauncher = registerForActivityResult(
        ActivityResultContracts.TakePicture()
    ) { saved ->
        hideKeyboardAndClearFocus()
        val uri = pendingCameraUri
        val file = pendingCameraFile
        pendingCameraUri = null
        pendingCameraFile = null
        if (saved && uri != null) {
            if (file != null && file.exists()) {
                lifecycleScope.launch(Dispatchers.IO) {
                    injectExifGpsAndTime(file)
                    withContext(Dispatchers.Main) {
                        if (selectedUris.none { it.toString() == uri.toString() }) {
                            selectedUris.add(uri)
                        }
                        metaCache.remove(uri.toString())
                        refreshSelectedPhotosUi()
                    }
                }
            } else if (selectedUris.none { it.toString() == uri.toString() }) {
                selectedUris.add(uri)
                refreshSelectedPhotosUi()
            }
        }
    }

    private val cameraPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        if (results[Manifest.permission.CAMERA] == true ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        ) {
            launchDirectCamera()
        } else {
            Toast.makeText(this, "Izin kamera diperlukan untuk memotret langsung.", Toast.LENGTH_SHORT).show()
        }
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        val hasPartialMedia = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) == PackageManager.PERMISSION_GRANTED
        val missingCritical = results.any { (perm, granted) ->
            if (granted) return@any false
            if (perm == Manifest.permission.READ_MEDIA_IMAGES && hasPartialMedia) return@any false
            if (perm == Manifest.permission.POST_NOTIFICATIONS) return@any false
            if (perm == Manifest.permission.ACCESS_MEDIA_LOCATION) return@any false
            true
        }
        if (missingCritical) {
            showPermissionSettingsDialog()
        }
    }

    // Cara A: Tambah foto ke daftar yang sudah ada (anti-dobel)
    private val galleryLauncher = registerForActivityResult(
        ActivityResultContracts.GetMultipleContents()
    ) { uris ->
        hideKeyboardAndClearFocus()
        if (uris.isNotEmpty()) {
            val existing = selectedUris.map { it.toString() }.toHashSet()
            for (u in uris) {
                if (!existing.contains(u.toString())) {
                    selectedUris.add(u)
                    existing.add(u.toString())
                }
            }
            refreshSelectedPhotosUi()
        }
    }

    private val uploadReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                UploadForegroundService.ACTION_PROGRESS -> {
                    val msg = intent.getStringExtra("message") ?: ""
                    val percent = intent.getIntExtra("percent", 0)
                    val isDone = intent.getBooleanExtra("isDone", false)
                    val hasErr = intent.getBooleanExtra("hasNetworkError", false)
                    val failedUris = intent.getStringArrayListExtra("failedUris")
                    applyUploadUiState(msg, percent, isDone, hasErr, failedUris)
                }
                UploadForegroundService.ACTION_QUOTA_BLOCKED -> {
                    val msg = intent.getStringExtra("message") ?: "🚫 Penyimpanan kantor sudah penuh."
                    applyQuotaBlockedUi(msg)
                }
                UploadForegroundService.ACTION_REVOKED -> {
                    handleRevokedSession()
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val prefs = getSharedPreferences(LoginActivity.PREFS_NAME, Context.MODE_PRIVATE)
        authToken = prefs.getString(LoginActivity.KEY_AUTH_TOKEN, "") ?: ""
        username = prefs.getString(LoginActivity.KEY_USERNAME, "") ?: ""
        if (authToken.isEmpty()) {
            startActivity(Intent(this, LoginActivity::class.java))
            finish()
            return
        }

        buildSingleScreenUi()
        if (savedInstanceState != null) {
            savedInstanceState.getString("pending_camera_uri")?.let { pendingCameraUri = Uri.parse(it) }
            savedInstanceState.getString("pending_camera_file")?.let { pendingCameraFile = java.io.File(it) }
            val restoredUris = savedInstanceState.getStringArrayList("selected_uris")
            if (!restoredUris.isNullOrEmpty()) {
                selectedUris.clear()
                restoredUris.forEach { selectedUris.add(Uri.parse(it)) }
                refreshSelectedPhotosUi()
            }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val uploadPrefs = getSharedPreferences(UploadForegroundService.PREFS_UPLOAD_STATE, Context.MODE_PRIVATE)
                if (uploadPrefs.getBoolean(UploadForegroundService.KEY_IS_UPLOADING, false)) {
                    Toast.makeText(this@MainActivity, "⏳ Upload tetap berjalan di latar belakang", Toast.LENGTH_SHORT).show()
                    moveTaskToBack(true)
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
        checkAndShowFriendlyPermissionIntro()
        loadActiveProjectsOnce()
        checkStorageQuotaStatus()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        pendingCameraUri?.let { outState.putString("pending_camera_uri", it.toString()) }
        pendingCameraFile?.let { outState.putString("pending_camera_file", it.absolutePath) }
        outState.putStringArrayList("selected_uris", ArrayList(selectedUris.map { it.toString() }))
    }

    private fun applyQuotaBlockedUi(msg: String) {
        isStorageBlocked = true
        progressUpload.visibility = View.GONE
        spinnerUpload.visibility = View.GONE
        uploadStatusRow.visibility = View.GONE
        tvStorageBanner.visibility = View.VISIBLE
        tvStorageBanner.text = msg
        tvStorageBanner.setBackgroundColor(Color.parseColor("#FEE2E2"))
        tvStorageBanner.setTextColor(Color.parseColor("#991B1B"))
        btnUpload.isEnabled = false
        btnUpload.text = "🔒 PENYIMPANAN PENUH"
    }

    private fun handleRevokedSession() {
        getSharedPreferences(LoginActivity.PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply()
        getSharedPreferences(UploadForegroundService.PREFS_UPLOAD_STATE, Context.MODE_PRIVATE).edit().clear().apply()
        if (isFinishing || isDestroyed) return
        AlertDialog.Builder(this)
            .setTitle("🔒 Akses Ditutup")
            .setMessage("Akses HP ini sudah ditutup Admin.")
            .setCancelable(false)
            .setPositiveButton("OK") { _, _ ->
                startActivity(Intent(this, LoginActivity::class.java))
                finish()
            }.show()
    }

    private fun applyUploadUiState(
        msg: String,
        percent: Int,
        isDone: Boolean,
        hasErr: Boolean,
        failedUris: ArrayList<String>? = null
    ) {
        progressUpload.visibility = if (isDone) View.GONE else View.VISIBLE
        if (!isDone) {
            if (percent > 0) {
                progressUpload.isIndeterminate = false
                progressUpload.max = 100
                progressUpload.progress = percent.coerceIn(0, 100)
            } else {
                progressUpload.isIndeterminate = true
            }
        }

        uploadStatusRow.visibility = View.VISIBLE
        spinnerUpload.visibility = if (isDone) View.GONE else View.VISIBLE
        tvUploadStatus.text = msg
        uploadStatusRow.background = roundedBg(
            if (hasErr) "#FEF3C7" else if (isDone) "#DCFCE7" else "#EFF6FF",
            12f
        )
        btnRetryBox.visibility = if (hasErr && !isStorageBlocked) View.VISIBLE else View.GONE

        if (isDone) {
            btnUpload.isEnabled = !isStorageBlocked
            getSharedPreferences(UploadForegroundService.PREFS_UPLOAD_STATE, Context.MODE_PRIVATE)
                .edit()
                .remove(UploadForegroundService.KEY_PENDING_DONE_MSG)
                .remove(UploadForegroundService.KEY_PENDING_FAILED_URIS)
                .apply()
            if (hasErr && !failedUris.isNullOrEmpty()) {
                selectedUris.clear()
                failedUris.forEach { selectedUris.add(Uri.parse(it)) }
                refreshSelectedPhotosUi()
            } else if (!hasErr) {
                showCompletionDialogAndReset(msg)
            }
        }
    }

    private fun syncPendingUploadState() {
        val prefs = getSharedPreferences(UploadForegroundService.PREFS_UPLOAD_STATE, Context.MODE_PRIVATE)
        if (prefs.getBoolean(UploadForegroundService.KEY_PENDING_REVOKED, false)) {
            prefs.edit().remove(UploadForegroundService.KEY_PENDING_REVOKED).apply()
            handleRevokedSession()
            return
        }
        val pendingQuotaMsg = prefs.getString(UploadForegroundService.KEY_PENDING_QUOTA_MSG, null)
        if (!pendingQuotaMsg.isNullOrBlank()) {
            prefs.edit().remove(UploadForegroundService.KEY_PENDING_QUOTA_MSG).apply()
            applyQuotaBlockedUi(pendingQuotaMsg)
            return
        }
        val pendingMsg = prefs.getString(UploadForegroundService.KEY_PENDING_DONE_MSG, null)
        if (!pendingMsg.isNullOrBlank()) {
            val hasErr = prefs.getBoolean(UploadForegroundService.KEY_PENDING_DONE_ERR, false)
            val failedRaw = prefs.getString(UploadForegroundService.KEY_PENDING_FAILED_URIS, null)
            val failedList = failedRaw?.split("\n")?.map { it.trim() }?.filter { it.isNotEmpty() }
                ?.let { ArrayList(it) }
            applyUploadUiState(pendingMsg, 100, isDone = true, hasErr = hasErr, failedUris = failedList)
            return
        }
        if (prefs.getBoolean(UploadForegroundService.KEY_IS_UPLOADING, false)) {
            val msg = prefs.getString(UploadForegroundService.KEY_STATUS_MSG, "⏳ Mengirim foto...") ?: "⏳ Mengirim foto..."
            val pct = prefs.getInt(UploadForegroundService.KEY_PERCENT, 0)
            btnUpload.isEnabled = false
            applyUploadUiState(msg, pct, isDone = false, hasErr = false)
            return
        } else {
            spinnerUpload.visibility = View.GONE
            progressUpload.visibility = View.GONE
            if (!isStorageBlocked) {
                btnUpload.isEnabled = true
            }
        }

        // Pulihkan antrean foto offline (jika sebelumnya gagal karena sinyal putus & app sempat ditutup)
        val offlinePrefs = getSharedPreferences(UploadForegroundService.PREFS_OFFLINE_QUEUE, Context.MODE_PRIVATE)
        val savedUrisRaw = offlinePrefs.getString(UploadForegroundService.KEY_OFFLINE_URIS, null)
        if (!savedUrisRaw.isNullOrBlank() && selectedUris.isEmpty()) {
            val savedProj = offlinePrefs.getString(UploadForegroundService.KEY_OFFLINE_PROJECT, "") ?: ""
            val savedSub = offlinePrefs.getString(UploadForegroundService.KEY_OFFLINE_SUBFOLDER, "") ?: ""
            val uriList = savedUrisRaw.split("\n").map { it.trim() }.filter { it.isNotEmpty() }
            val validUris = uriList.filter { uStr ->
                val u = Uri.parse(uStr)
                if (u.scheme == "file") {
                    u.path?.let { java.io.File(it).exists() } == true
                } else {
                    try {
                        contentResolver.openInputStream(u)?.use { true } ?: false
                    } catch (_: Exception) {
                        false
                    }
                }
            }
            if (validUris.isNotEmpty()) {
                if (savedProj.isNotEmpty()) actvProject.setText(savedProj, false)
                val dateMatch = Regex("""^(\d{2}-\d{2}-\d{4})(?:\s+(.*))?$""").find(savedSub.trim())
                if (dateMatch != null) {
                    etDate.setText(dateMatch.groupValues[1])
                    etNote.setText(dateMatch.groupValues[2].trim())
                } else if (savedSub.isNotEmpty()) {
                    etNote.setText(savedSub)
                }
                validUris.forEach { selectedUris.add(Uri.parse(it)) }
                updatePathBanner()
                refreshSelectedPhotosUi()
                applyUploadUiState(
                    "📶 ${validUris.size} foto tertunda saat offline. Tekan KIRIM ULANG saat sinyal stabil.",
                    0,
                    isDone = true,
                    hasErr = true
                )
            } else {
                offlinePrefs.edit().clear().apply()
            }
        }
    }

    private fun launchDirectCamera() {
        val camGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        val fineGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarseGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

        if (!camGranted) {
            cameraPermLauncher.launch(
                arrayOf(
                    Manifest.permission.CAMERA,
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                )
            )
            return
        }

        if (!fineGranted && !coarseGranted) {
            val prefs = getSharedPreferences(LoginActivity.PREFS_NAME, Context.MODE_PRIVATE)
            if (!prefs.getBoolean("asked_cam_loc", false)) {
                prefs.edit().putBoolean("asked_cam_loc", true).apply()
                cameraPermLauncher.launch(
                    arrayOf(
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                    )
                )
                return
            }
        }

        warmUpLocationFix()

        try {
            val dir = getExternalFilesDir(Environment.DIRECTORY_PICTURES) ?: cacheDir
            val file = java.io.File(dir, "PROYEK_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            pendingCameraFile = file
            pendingCameraUri = uri
            cameraLauncher.launch(uri)
        } catch (e: Exception) {
            Toast.makeText(this, "Gagal membuka kamera: ${e.message}", Toast.LENGTH_SHORT).show()
        }
    }

    private fun stopLocationWarmUp() {
        locationTimeoutHandler.removeCallbacks(locationTimeoutRunnable)
        val listener = activeLocationListener ?: return
        activeLocationListener = null
        try {
            val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
            lm.removeUpdates(listener)
        } catch (_: Exception) {}
    }

    private fun warmUpLocationFix() {
        val hasLocPerm =
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!hasLocPerm) return

        try {
            stopLocationWarmUp()
            val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
            val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER)
            var best: Location? = lastCameraLocation
            for (p in providers) {
                try {
                    val loc = lm.getLastKnownLocation(p)
                    if (loc != null && (best == null || loc.time > best.time)) {
                        best = loc
                    }
                } catch (_: SecurityException) {}
            }
            lastCameraLocation = best

            val activeProvider = when {
                lm.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
                lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
                else -> null
            }
            if (activeProvider != null) {
                val listener = object : LocationListener {
                    override fun onLocationChanged(location: Location) {
                        lastCameraLocation = location
                        stopLocationWarmUp()
                    }
                    override fun onProviderEnabled(provider: String) {}
                    override fun onProviderDisabled(provider: String) {}
                    @Deprecated("Deprecated in Java")
                    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
                }
                activeLocationListener = listener
                lm.requestLocationUpdates(activeProvider, 0L, 0f, listener, Looper.getMainLooper())
                locationTimeoutHandler.postDelayed(locationTimeoutRunnable, 15_000L)
            }
        } catch (_: Exception) {}
    }

    private fun injectExifGpsAndTime(file: java.io.File) {
        try {
            val exif = ExifInterface(file.absolutePath)
            val loc = lastCameraLocation
            val isLocFresh = loc != null && (System.currentTimeMillis() - loc.time) < 5 * 60 * 1000L
            if (exif.latLong == null && loc != null && isLocFresh) {
                exif.setLatLong(loc.latitude, loc.longitude)
            }
            if (exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL).isNullOrBlank()) {
                val sdf = SimpleDateFormat("yyyy:MM:dd HH:mm:ss", Locale("id", "ID")).apply {
                    timeZone = TimeZone.getTimeZone("Asia/Jakarta")
                }
                exif.setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, sdf.format(java.util.Date()))
            }
            exif.saveAttributes()
        } catch (_: Exception) {}
    }

    override fun onStart() {
        super.onStart()
        val filter = IntentFilter().apply {
            addAction(UploadForegroundService.ACTION_PROGRESS)
            addAction(UploadForegroundService.ACTION_REVOKED)
            addAction(UploadForegroundService.ACTION_QUOTA_BLOCKED)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(uploadReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(uploadReceiver, filter)
        }
        syncPendingUploadState()
    }

    override fun onStop() {
        super.onStop()
        stopLocationWarmUp()
        try { unregisterReceiver(uploadReceiver) } catch (_: Exception) {}
    }

    override fun onDestroy() {
        super.onDestroy()
        stopLocationWarmUp()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun roundedBg(fillHex: String, radiusDp: Float, strokeHex: String? = null, strokeDp: Int = 0): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = radiusDp * resources.displayMetrics.density
            setColor(Color.parseColor(fillHex))
            if (strokeHex != null && strokeDp > 0) {
                setStroke(dp(strokeDp), Color.parseColor(strokeHex))
            }
        }
    }

    private fun makeFieldLabel(label: String): TextView {
        return TextView(this).apply {
            text = label
            textSize = 12f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#475569"))
            setPadding(dp(2), dp(10), 0, dp(4))
        }
    }

    private fun getTodayWibString(): String {
        val sdf = SimpleDateFormat("dd-MM-yyyy", Locale("id", "ID"))
        sdf.timeZone = TimeZone.getTimeZone("Asia/Jakarta")
        return sdf.format(Calendar.getInstance(TimeZone.getTimeZone("Asia/Jakarta")).time)
    }

    private fun hideKeyboardAndClearFocus() {
        actvProject.clearFocus()
        etNote.clearFocus()
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        val target = currentFocus ?: window.decorView
        imm?.hideSoftInputFromWindow(target.windowToken, 0)
    }

    private fun buildSingleScreenUi() {
        val shell = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#F1F5F9"))
            isFocusableInTouchMode = true
        }

        // Top App Bar Navy seragam dengan Web App
        val topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#0F172A"))
            setPadding(dp(16), dp(12), dp(16), dp(12))
            elevation = dp(4).toFloat()
        }
        val tvTitle = TextView(this).apply {
            text = "📸 DokProyek"
            textSize = 18f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val tvUserPill = TextView(this).apply {
            text = if (username.isNotEmpty()) "👷 $username" else "👷 Lapangan"
            textSize = 12f
            setTextColor(Color.parseColor("#FDE68A"))
            background = roundedBg("#1E293B", 20f)
            setPadding(dp(10), dp(4), dp(10), dp(4))
        }
        topBar.addView(tvTitle)
        topBar.addView(tvUserPill)

        val scroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            setBackgroundColor(Color.parseColor("#F1F5F9"))
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(16))
        }

        tvStorageBanner = TextView(this).apply {
            visibility = View.GONE
            textSize = 13f
            setPadding(dp(12), dp(10), dp(12), dp(10))
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            lp.setMargins(0, 0, 0, dp(10))
            layoutParams = lp
        }

        // Kartu Form Input Modern (tanpa kaku)
        val formCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg("#FFFFFF", 16f, "#E2E8F0", 1)
            elevation = dp(2).toFloat()
            setPadding(dp(16), dp(10), dp(16), dp(16))
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            lp.setMargins(0, 0, 0, dp(12))
            layoutParams = lp
        }

        actvProject = AutoCompleteTextView(this).apply {
            hint = "Ketik / Pilih Nama Proyek"
            textSize = 15f
            setTextColor(Color.parseColor("#0F172A"))
            setHintTextColor(Color.parseColor("#94A3B8"))
            background = roundedBg("#F8FAFC", 12f, "#CBD5E1", 1)
            setPadding(dp(14), dp(12), dp(14), dp(12))
            minHeight = dp(48)
            threshold = 0
            setDropDownBackgroundDrawable(roundedBg("#FFFFFF", 14f, "#CBD5E1", 1))
            setOnClickListener {
                if (projectSuggestions.isNotEmpty()) showDropDown()
            }
            setOnFocusChangeListener { _, hasFocus ->
                if (hasFocus && projectSuggestions.isNotEmpty()) showDropDown()
            }
        }
        projectAdapter = ArrayAdapter(this, android.R.layout.simple_dropdown_item_1line, projectSuggestions)
        actvProject.setAdapter(projectAdapter)

        btnCreateProject = Button(this).apply {
            visibility = View.GONE
            background = roundedBg("#E2E8F0", 12f)
            setTextColor(Color.parseColor("#0F172A"))
            textSize = 13f
            isAllCaps = false
            minHeight = dp(44)
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            lp.setMargins(0, dp(8), 0, 0)
            layoutParams = lp
        }

        actvProject.setOnItemClickListener { _, _, _, _ ->
            actvProject.dismissDropDown()
            hideKeyboardAndClearFocus()
            updatePathBanner()
        }

        actvProject.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                val q = s?.toString()?.trim() ?: ""
                if (!actvProject.isPerformingCompletion) {
                    filterProjectsLocally(q)
                }
                updatePathBanner()
            }
            override fun afterTextChanged(s: Editable?) {}
        })

        btnCreateProject.setOnClickListener {
            btnCreateProject.visibility = View.GONE
            updatePathBanner()
        }

        etDate = EditText(this).apply {
            setText(getTodayWibString())
            isFocusable = false
            textSize = 15f
            setTextColor(Color.parseColor("#0F172A"))
            background = roundedBg("#F8FAFC", 12f, "#CBD5E1", 1)
            setPadding(dp(14), dp(12), dp(14), dp(12))
            minHeight = dp(48)
            hint = "Tanggal Foto"
            setOnClickListener {
                hideKeyboardAndClearFocus()
                openDatePicker()
            }
        }

        etNote = EditText(this).apply {
            hint = "Contoh: progress 10%, pasang atap"
            textSize = 15f
            setTextColor(Color.parseColor("#0F172A"))
            setHintTextColor(Color.parseColor("#94A3B8"))
            background = roundedBg("#F8FAFC", 12f, "#CBD5E1", 1)
            setPadding(dp(14), dp(12), dp(14), dp(12))
            minHeight = dp(48)
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) { updatePathBanner() }
                override fun afterTextChanged(s: Editable?) {}
            })
        }

        tvPathBanner = TextView(this).apply {
            textSize = 13f
            setTextColor(Color.parseColor("#92400E"))
            background = roundedBg("#FEF3C7", 12f, "#FDE68A", 1)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            lp.setMargins(0, dp(12), 0, 0)
            layoutParams = lp
        }

        formCard.addView(makeFieldLabel("🏗️ Nama Proyek"))
        formCard.addView(actvProject)
        formCard.addView(btnCreateProject)
        formCard.addView(makeFieldLabel("📅 Tanggal Foto"))
        formCard.addView(etDate)
        formCard.addView(makeFieldLabel("📝 Keterangan Progres"))
        formCard.addView(etNote)
        formCard.addView(tvPathBanner)

        btnPickGallery = Button(this).apply {
            text = "🖼️ GALERI"
            textSize = 14f
            setTypeface(null, Typeface.BOLD)
            isAllCaps = false
            minHeight = dp(52)
            background = roundedBg("#0F172A", 14f)
            setTextColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                setMargins(0, 0, dp(6), 0)
            }
            setOnClickListener {
                hideKeyboardAndClearFocus()
                galleryLauncher.launch("image/*")
            }
        }

        val btnDirectCamera = Button(this).apply {
            text = "📷 KAMERA"
            textSize = 14f
            setTypeface(null, Typeface.BOLD)
            isAllCaps = false
            minHeight = dp(52)
            background = roundedBg("#0284C7", 14f)
            setTextColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                setMargins(dp(6), 0, 0, 0)
            }
            setOnClickListener {
                hideKeyboardAndClearFocus()
                launchDirectCamera()
            }
        }

        val photoPickerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            addView(btnPickGallery)
            addView(btnDirectCamera)
        }

        tvPhotoSummary = TextView(this).apply {
            text = "Belum ada foto dipilih."
            textSize = 13f
            setTextColor(Color.parseColor("#475569"))
            setPadding(dp(4), dp(12), dp(4), dp(8))
        }

        previewContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, 0, 0, dp(8))
        }

        btnUpload = Button(this).apply {
            text = "🚀 KIRIM 0 FOTO"
            textSize = 16f
            setTypeface(null, Typeface.BOLD)
            isAllCaps = false
            minHeight = dp(54)
            background = roundedBg("#F59E0B", 14f)
            setTextColor(Color.parseColor("#0F172A"))
            setOnClickListener {
                hideKeyboardAndClearFocus()
                startUploadService()
            }
        }

        spinnerUpload = ProgressBar(this).apply {
            layoutParams = LinearLayout.LayoutParams(dp(38), dp(38)).apply {
                setMargins(0, 0, dp(12), 0)
            }
            indeterminateTintList = ColorStateList.valueOf(Color.parseColor("#F59E0B"))
        }

        tvUploadStatus = TextView(this).apply {
            textSize = 13f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }

        uploadStatusRow = LinearLayout(this).apply {
            visibility = View.GONE
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = roundedBg("#EFF6FF", 12f)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            lp.setMargins(0, 0, 0, dp(8))
            layoutParams = lp
            addView(spinnerUpload)
            addView(tvUploadStatus)
        }

        progressUpload = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            visibility = View.GONE
            isIndeterminate = false
            max = 100
            progressTintList = ColorStateList.valueOf(Color.parseColor("#F59E0B"))
            indeterminateTintList = ColorStateList.valueOf(Color.parseColor("#F59E0B"))
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(8))
            lp.setMargins(0, 0, 0, dp(10))
            layoutParams = lp
        }

        btnRetryBox = Button(this).apply {
            visibility = View.GONE
            text = "🔄 KIRIM ULANG"
            isAllCaps = false
            minHeight = dp(46)
            background = roundedBg("#F97316", 12f)
            setTextColor(Color.WHITE)
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            lp.setMargins(0, 0, 0, dp(8))
            layoutParams = lp
            setOnClickListener { startUploadService() }
        }

        root.addView(tvStorageBanner)
        root.addView(formCard)
        root.addView(photoPickerRow)
        root.addView(tvPhotoSummary)
        root.addView(previewContainer)

        scroll.addView(root)

        val bottomBar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
            elevation = dp(8).toFloat()
            setPadding(dp(16), dp(12), dp(16), dp(14))
            addView(uploadStatusRow)
            addView(progressUpload)
            addView(btnRetryBox)
            addView(btnUpload)
        }

        shell.addView(topBar)
        shell.addView(scroll)
        shell.addView(bottomBar)
        ViewCompat.setOnApplyWindowInsetsListener(shell) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(shell)
        updatePathBanner()
    }

    private fun openDatePicker() {
        val idLocale = Locale("id", "ID")
        val cal = Calendar.getInstance(TimeZone.getTimeZone("Asia/Jakarta"))
        val currentText = etDate.text.toString().trim()
        if (currentText.matches(Regex("""\d{2}-\d{2}-\d{4}"""))) {
            try {
                val sdf = SimpleDateFormat("dd-MM-yyyy", idLocale).apply {
                    timeZone = TimeZone.getTimeZone("Asia/Jakarta")
                }
                sdf.parse(currentText)?.let { cal.time = it }
            } catch (_: Exception) {}
        }

        val cfg = Configuration(resources.configuration).apply { setLocale(idLocale) }
        val localizedContext = createConfigurationContext(cfg)
        val dialog = DatePickerDialog(localizedContext, { _, y, m, d ->
            val formatted = String.format(Locale.US, "%02d-%02d-%04d", d, m + 1, y)
            etDate.setText(formatted)
            updatePathBanner()
        }, cal.get(Calendar.YEAR), cal.get(Calendar.MONTH), cal.get(Calendar.DAY_OF_MONTH))
        dialog.show()
    }

    private fun updatePathBanner() {
        val proj = actvProject.text.toString().trim().ifEmpty { "{Nama Proyek}" }
        val date = etDate.text.toString().trim()
        val note = etNote.text.toString().trim()
        val sub = if (note.isEmpty()) date else "$date $note"
        tvPathBanner.text = "📂 Folder Tujuan: $proj > $sub"
    }

    private fun decodeSmallThumbnail(uri: Uri, targetPx: Int): Bitmap? {
        val key = uri.toString()
        if (thumbCache.containsKey(key)) return thumbCache[key]
        val bmp = try {
            val optsBounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, optsBounds) }
            var sample = 1
            val w = optsBounds.outWidth
            val h = optsBounds.outHeight
            if (w > 0 && h > 0) {
                while ((w / sample) > targetPx * 2 && (h / sample) > targetPx * 2) {
                    sample *= 2
                }
            }
            val optsDecode = BitmapFactory.Options().apply {
                inSampleSize = sample
                inPreferredConfig = Bitmap.Config.RGB_565
            }
            contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, optsDecode) }
        } catch (_: Exception) {
            null
        }
        if (thumbCache.size >= 40) {
            val oldestKey = thumbCache.keys.firstOrNull()
            if (oldestKey != null) thumbCache.remove(oldestKey)
        }
        thumbCache[key] = bmp
        return bmp
    }

    private fun updateUploadButtonLabel() {
        if (isStorageBlocked) {
            btnUpload.isEnabled = false
            btnUpload.text = "🔒 PENYIMPANAN PENUH"
        } else {
            btnUpload.text = "🚀 KIRIM ${selectedUris.size} FOTO"
        }
    }

    private fun refreshSelectedPhotosUi() {
        refreshUiJob?.cancel()
        previewContainer.removeAllViews()

        if (selectedUris.isEmpty()) {
            tvPhotoSummary.text = "Belum ada foto dipilih."
            btnPickGallery.text = "🖼️ GALERI"
            updateUploadButtonLabel()
            return
        }

        val snapshot = selectedUris.toList()
        tvPhotoSummary.text = "⏳ Memuat ${snapshot.size} foto..."
        btnPickGallery.text = "➕ GALERI"
        updateUploadButtonLabel()

        val thumbPx = dp(54)
        refreshUiJob = lifecycleScope.launch {
            val items = withContext(Dispatchers.IO) {
                snapshot.map { uri ->
                    val key = uri.toString()
                    val (fileName, info) = metaCache.getOrPut(key) {
                        val (name, _) = RawFileStreamer.getFileNameAndSize(this@MainActivity, uri)
                        val exif = ExifBadge.inspect(this@MainActivity, uri)
                        Pair(name, exif)
                    }
                    val bmp = decodeSmallThumbnail(uri, thumbPx)
                    Triple(uri, Pair(fileName, info), bmp)
                }
            }

            previewContainer.removeAllViews()
            var withGps = 0
            var noGps = 0

            for ((uri, meta, bmp) in items) {
                val (fileName, info) = meta
                if (info.hasGps) withGps++ else noGps++

                val rowCard = LinearLayout(this@MainActivity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    background = roundedBg("#FFFFFF", 14f, "#E2E8F0", 1)
                    elevation = dp(1).toFloat()
                    setPadding(dp(10), dp(10), dp(10), dp(10))
                    val lp = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT
                    )
                    lp.setMargins(0, 0, 0, dp(8))
                    layoutParams = lp
                }

                val thumb = ImageView(this@MainActivity).apply {
                    layoutParams = LinearLayout.LayoutParams(thumbPx, thumbPx)
                    scaleType = ImageView.ScaleType.CENTER_CROP
                    background = roundedBg("#E2E8F0", 10f)
                    clipToOutline = true
                    if (bmp != null) {
                        setImageBitmap(bmp)
                    } else {
                        setImageResource(android.R.drawable.ic_menu_gallery)
                    }
                }

                val textCol = LinearLayout(this@MainActivity).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                    setPadding(dp(12), 0, dp(8), 0)
                }

                val tvName = TextView(this@MainActivity).apply {
                    text = fileName
                    textSize = 13f
                    setTypeface(null, Typeface.BOLD)
                    setTextColor(Color.parseColor("#0F172A"))
                    maxLines = 1
                }

                val tvBadge = TextView(this@MainActivity).apply {
                    text = info.badgeText
                    textSize = 11f
                    setTextColor(
                        if (info.hasGps) Color.parseColor("#047857") else Color.parseColor("#C2410C")
                    )
                }

                val btnRemove = Button(this@MainActivity).apply {
                    text = "✕"
                    textSize = 14f
                    background = roundedBg("#FEE2E2", 10f)
                    setTextColor(Color.parseColor("#DC2626"))
                    layoutParams = LinearLayout.LayoutParams(dp(40), dp(40))
                    setPadding(0, 0, 0, 0)
                    setOnClickListener {
                        selectedUris.removeAll { it.toString() == uri.toString() }
                        refreshSelectedPhotosUi()
                    }
                }

                textCol.addView(tvName)
                textCol.addView(tvBadge)
                rowCard.addView(thumb)
                rowCard.addView(textCol)
                rowCard.addView(btnRemove)
                previewContainer.addView(rowCard)
            }

            tvPhotoSummary.text = "Dipilih ${selectedUris.size} foto:\n📍 Lokasi Ada: $withGps foto\n⚠️ Tanpa Lokasi (Tetap Bisa Kirim): $noGps foto"
            updateUploadButtonLabel()
        }
    }

    private fun showCompletionDialogAndReset(msg: String) {
        AlertDialog.Builder(this)
            .setTitle("✅ Pengiriman Selesai")
            .setMessage(msg)
            .setCancelable(false)
            .setPositiveButton("OK") { _, _ ->
                actvProject.setText("")
                etDate.setText(getTodayWibString())
                etNote.setText("")
                selectedUris.clear()
                refreshSelectedPhotosUi()
                updatePathBanner()
                uploadStatusRow.visibility = View.GONE
                progressUpload.visibility = View.GONE
                hideKeyboardAndClearFocus()
            }.show()
    }

    private fun startUploadService() {
        val proj = actvProject.text.toString().trim()
        val date = etDate.text.toString().trim()
        val note = etNote.text.toString().trim()
        if (proj.isEmpty() || selectedUris.isEmpty()) {
            AlertDialog.Builder(this)
                .setMessage("Pilih nama proyek dan minimal 1 foto dari Galeri dulu ya.")
                .setPositiveButton("OK", null).show()
            return
        }
        val subFolder = if (note.isEmpty()) date else "$date $note"
        val uriStrings = ArrayList(selectedUris.map { it.toString() })

        btnUpload.isEnabled = false
        btnRetryBox.visibility = View.GONE
        progressUpload.visibility = View.VISIBLE
        progressUpload.isIndeterminate = true
        uploadStatusRow.visibility = View.VISIBLE
        uploadStatusRow.background = roundedBg("#EFF6FF", 12f)
        spinnerUpload.visibility = View.VISIBLE
        tvUploadStatus.text = "Memulai pengiriman ${uriStrings.size} foto..."

        val svcIntent = Intent(this, UploadForegroundService::class.java).apply {
            putStringArrayListExtra(UploadForegroundService.EXTRA_URIS, uriStrings)
            putExtra(UploadForegroundService.EXTRA_PROJECT, proj)
            putExtra(UploadForegroundService.EXTRA_SUBFOLDER, subFolder)
            putExtra(UploadForegroundService.EXTRA_TOKEN, authToken)
        }
        ContextCompat.startForegroundService(this, svcIntent)
    }

    private fun loadActiveProjectsOnce() {
        lifecycleScope.launch(Dispatchers.IO) {
            try {
                val url = RawFileStreamer.getGasUrl(this@MainActivity)
                val names = mutableListOf<String>()

                val payloadLight = JSONObject().apply {
                    put("action", "LIST_PROJECT_NAMES")
                    put("authToken", authToken)
                }
                val reqLight = Request.Builder()
                    .url(url)
                    .post(payloadLight.toString().toRequestBody("text/plain;charset=utf-8".toMediaType()))
                    .build()
                val jsonLight = RawFileStreamer.httpClient.newCall(reqLight).execute().use { resp ->
                    JSONObject(resp.body?.string() ?: "{}")
                }
                val lightCode = jsonLight.optString("code")
                if (lightCode == "TOKEN_REVOKED" || lightCode == "UNAUTHORIZED") {
                    withContext(Dispatchers.Main) { handleRevokedSession() }
                    return@launch
                }

                if (jsonLight.optString("status") == "success" && jsonLight.has("projectNames")) {
                    val arr = jsonLight.getJSONArray("projectNames")
                    for (i in 0 until arr.length()) {
                        names.add(arr.getString(i))
                    }
                } else {
                    // Fallback jika backend GAS belum update ke LIST_PROJECT_NAMES
                    val payloadFallback = JSONObject().apply {
                        put("action", "SEARCH_PROJECTS")
                        put("authToken", authToken)
                        put("query", "")
                        put("includeArchived", false)
                        put("limit", 200)
                    }
                    val reqFallback = Request.Builder()
                        .url(url)
                        .post(payloadFallback.toString().toRequestBody("text/plain;charset=utf-8".toMediaType()))
                        .build()
                    val jsonFallback = RawFileStreamer.httpClient.newCall(reqFallback).execute().use { resp ->
                        JSONObject(resp.body?.string() ?: "{}")
                    }
                    val fbCode = jsonFallback.optString("code")
                    if (fbCode == "TOKEN_REVOKED" || fbCode == "UNAUTHORIZED") {
                        withContext(Dispatchers.Main) { handleRevokedSession() }
                        return@launch
                    }
                    if (jsonFallback.optString("status") == "success" && jsonFallback.has("projects")) {
                        val arr = jsonFallback.getJSONArray("projects")
                        for (i in 0 until arr.length()) {
                            names.add(arr.getJSONObject(i).getString("projectName"))
                        }
                    }
                }

                withContext(Dispatchers.Main) {
                    allActiveProjects.clear()
                    allActiveProjects.addAll(names.distinct())
                    filterProjectsLocally(actvProject.text.toString().trim())
                }
            } catch (_: Exception) {}
        }
    }

    private fun filterProjectsLocally(query: String) {
        val matches = if (query.isEmpty()) {
            allActiveProjects.toList()
        } else {
            allActiveProjects.filter { it.contains(query, ignoreCase = true) }
        }
        projectSuggestions.clear()
        projectSuggestions.addAll(matches)

        // Baris dropdown lebih ringkas (tidak terlalu renggang) & maksimal 5 terlihat (scrollable)
        projectAdapter = object : ArrayAdapter<String>(this, android.R.layout.simple_dropdown_item_1line, ArrayList(matches)) {
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                val tv = (convertView as? TextView) ?: TextView(context).apply {
                    textSize = 15f
                    setTextColor(Color.parseColor("#0F172A"))
                    setPadding(dp(16), dp(11), dp(16), dp(11))
                }
                tv.text = getItem(position) ?: ""
                return tv
            }
        }
        actvProject.setAdapter(projectAdapter)
        actvProject.dropDownHeight = if (matches.size > 5) dp(235) else ViewGroup.LayoutParams.WRAP_CONTENT
        if (actvProject.hasFocus() && matches.isNotEmpty()) {
            actvProject.showDropDown()
        }

        val exactMatch = allActiveProjects.any { it.equals(query, ignoreCase = true) }
        if (query.isNotEmpty() && !exactMatch) {
            btnCreateProject.visibility = View.VISIBLE
            btnCreateProject.text = "[+ Buat Proyek Baru: \"$query\"]"
        } else {
            btnCreateProject.visibility = View.GONE
        }
    }

    private fun getRequiredPermissions(): Array<String> {
        return when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> arrayOf(
                Manifest.permission.READ_MEDIA_IMAGES,
                Manifest.permission.ACCESS_MEDIA_LOCATION,
                Manifest.permission.POST_NOTIFICATIONS
            )
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> arrayOf(
                Manifest.permission.READ_EXTERNAL_STORAGE,
                Manifest.permission.ACCESS_MEDIA_LOCATION
            )
            else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
    }

    private fun checkAndShowFriendlyPermissionIntro() {
        val hasPartialMedia = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) == PackageManager.PERMISSION_GRANTED
        val missing = getRequiredPermissions().filter { perm ->
            if (perm == Manifest.permission.READ_MEDIA_IMAGES && hasPartialMedia) return@filter false
            ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            AlertDialog.Builder(this)
                .setTitle("Izin Buka Galeri & Notifikasi")
                .setMessage("Supaya foto bisa diambil dari Galeri dan notifikasi selesai tampil saat layar dikunci, sebentar lagi tekan tombol IZINKAN ya.")
                .setCancelable(false)
                .setPositiveButton("Lanjut") { _, _ ->
                    permissionLauncher.launch(missing.toTypedArray())
                }.show()
            return
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            val prefs = getSharedPreferences(LoginActivity.PREFS_NAME, Context.MODE_PRIVATE)
            val askedBattery = prefs.getBoolean("asked_battery_opt", false)
            if (!pm.isIgnoringBatteryOptimizations(packageName) && !askedBattery) {
                prefs.edit().putBoolean("asked_battery_opt", true).apply()
                AlertDialog.Builder(this)
                    .setTitle("🔋 Agar Upload Tetap Jalan Saat Layar Dikunci")
                    .setMessage("HP ini memiliki penghemat baterai yang bisa menghentikan upload saat layar dikunci atau pindah ke WA.\n\nTekan IZINKAN agar pengiriman foto tetap jalan di latar belakang.")
                    .setPositiveButton("Izinkan") { _, _ ->
                        try {
                            startActivity(
                                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                                    .setData(Uri.parse("package:$packageName"))
                            )
                        } catch (_: Exception) {}
                    }
                    .setNegativeButton("Nanti", null)
                    .show()
            }
        }
    }

    private fun showPermissionSettingsDialog() {
        AlertDialog.Builder(this)
            .setTitle("Izin Belum Aktif")
            .setMessage("Aplikasi perlu izin Galeri agar bisa mengambil foto. Buka pengaturan HP untuk mengaktifkan?")
            .setPositiveButton("Buka Pengaturan Izin HP") { _, _ ->
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", packageName, null)
                }
                startActivity(intent)
            }
            .setNegativeButton("Tutup", null).show()
    }

    private fun checkStorageQuotaStatus() {
        lifecycleScope.launch(Dispatchers.IO) {
            try {
                val payload = JSONObject().apply {
                    put("action", "GET_STORAGE_STATUS")
                    put("authToken", authToken)
                }
                val req = Request.Builder()
                    .url(RawFileStreamer.getGasUrl(this@MainActivity))
                    .post(payload.toString().toRequestBody("text/plain;charset=utf-8".toMediaType()))
                    .build()
                val json = RawFileStreamer.httpClient.newCall(req).execute().use { resp ->
                    JSONObject(resp.body?.string() ?: "{}")
                }
                val code = json.optString("code")
                if (code == "TOKEN_REVOKED" || code == "UNAUTHORIZED") {
                    withContext(Dispatchers.Main) { handleRevokedSession() }
                    return@launch
                }
                if (json.optString("status") == "success" && json.has("storage")) {
                    val st = json.getJSONObject("storage")
                    val allowed = st.optBoolean("allowed", true)
                    val pct = st.optInt("percent", 0)
                    val usedGb = st.optDouble("usedGb", 0.0)
                    val limitGb = st.optDouble("limitGb", 5.0)
                    val msg = st.optString("message", "")

                    withContext(Dispatchers.Main) {
                        if (!allowed || pct >= 100) {
                            applyQuotaBlockedUi(
                                msg.ifEmpty { "🚫 Penyimpanan kantor sudah penuh (${String.format(Locale.US, "%.2f", usedGb)} GB / $limitGb GB). Hubungi Admin." }
                            )
                        } else if (pct >= 85) {
                            tvStorageBanner.visibility = View.VISIBLE
                            tvStorageBanner.text = "⚠️ Penyimpanan hampir penuh (${String.format(Locale.US, "%.2f", usedGb)} GB / $limitGb GB). Beritahu Admin kantor."
                            tvStorageBanner.setBackgroundColor(Color.parseColor("#FEF3C7"))
                            tvStorageBanner.setTextColor(Color.parseColor("#92400E"))
                        }
                    }
                }
            } catch (_: Exception) {}
        }
    }
}
