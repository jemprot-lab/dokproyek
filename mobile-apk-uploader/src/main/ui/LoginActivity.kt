package com.kontraktor.dokproyek.uploader.ui

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputFilter
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import com.kontraktor.dokproyek.uploader.services.RawFileStreamer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

class LoginActivity : AppCompatActivity() {

    companion object {
        const val PREFS_NAME = "dokproyek_prefs"
        const val KEY_AUTH_TOKEN = "auth_token"
        const val KEY_USERNAME = "username"
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val savedToken = prefs.getString(KEY_AUTH_TOKEN, null)
        if (!savedToken.isNullOrEmpty()) {
            goToMain()
            return
        }

        val scroll = ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(Color.parseColor("#0F172A"))
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#0F172A"))
            setPadding(dp(20), dp(20), dp(20), dp(20))
        }

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
            setPadding(dp(20), dp(24), dp(20), dp(24))
        }

        val title = TextView(this).apply {
            text = "🏗️ Masuk Aplikasi Proyek"
            textSize = 22f
            setTextColor(Color.parseColor("#0F172A"))
            gravity = Gravity.CENTER
        }

        val subtitle = TextView(this).apply {
            text = "Cukup masuk 1 kali saja.\nMasukkan nama akun dan PIN 6 angka dari Admin."
            textSize = 14f
            setTextColor(Color.parseColor("#64748B"))
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, dp(16))
        }

        val etUsername = EditText(this).apply {
            hint = "Nama Akun (contoh: mandor_agus)"
            textSize = 16f
            minHeight = dp(52)
        }

        val etPin = EditText(this).apply {
            hint = "PIN 6 Angka"
            textSize = 20f
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            filters = arrayOf(InputFilter.LengthFilter(6))
            minHeight = dp(52)
        }

        val tvError = TextView(this).apply {
            textSize = 14f
            setTextColor(Color.parseColor("#EF4444"))
            visibility = View.GONE
            setPadding(0, dp(8), 0, dp(8))
        }

        val btnLogin = Button(this).apply {
            text = "MASUK SEKARANG"
            textSize = 16f
            setBackgroundColor(Color.parseColor("#F59E0B"))
            setTextColor(Color.parseColor("#0F172A"))
            minHeight = dp(54)
        }

        btnLogin.setOnClickListener {
            val uname = etUsername.text.toString().trim()
            val pin = etPin.text.toString().trim()
            if (uname.isEmpty() || pin.length != 6) {
                tvError.text = "Isi nama akun dan PIN 6 angka dengan benar."
                tvError.visibility = View.VISIBLE
                return@setOnClickListener
            }

            btnLogin.isEnabled = false
            btnLogin.text = "⏳ Sedang memeriksa..."
            tvError.visibility = View.GONE

            lifecycleScope.launch(Dispatchers.IO) {
                try {
                    val deviceId = Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID)
                        ?.trim()
                        ?.takeIf { it.isNotEmpty() }
                        ?: "android-${Build.MODEL}-${Build.ID}"
                    val payload = JSONObject().apply {
                        put("action", "LOGIN")
                        put("username", uname)
                        put("password", pin)
                        put("deviceId", deviceId)
                    }
                    val req = Request.Builder()
                        .url(RawFileStreamer.getGasUrl(this@LoginActivity))
                        .post(payload.toString().toRequestBody("text/plain;charset=utf-8".toMediaType()))
                        .build()

                    val json = RawFileStreamer.httpClient.newCall(req).execute().use { resp ->
                        if (!resp.isSuccessful) {
                            throw java.io.IOException("Server HTTP ${resp.code}")
                        }
                        JSONObject(resp.body?.string() ?: "{}")
                    }

                    withContext(Dispatchers.Main) {
                        if (json.optString("status") == "success") {
                            val userObj = json.getJSONObject("user")
                            val role = userObj.optString("role", "").uppercase()
                            if (role != "UPLOADER" && role != "ADMIN") {
                                tvError.text = "Akun dengan role $role tidak diizinkan login di APK Uploader."
                                tvError.visibility = View.VISIBLE
                                btnLogin.isEnabled = true
                                btnLogin.text = "MASUK SEKARANG"
                                return@withContext
                            }
                            prefs.edit()
                                .putString(KEY_AUTH_TOKEN, userObj.getString("authToken"))
                                .putString(KEY_USERNAME, userObj.getString("username"))
                                .apply()
                            goToMain()
                        } else {
                            tvError.text = json.optString("message", "Nama akun atau PIN salah.")
                            tvError.visibility = View.VISIBLE
                            btnLogin.isEnabled = true
                            btnLogin.text = "MASUK SEKARANG"
                        }
                    }
                } catch (e: Exception) {
                    withContext(Dispatchers.Main) {
                        tvError.text = "Sinyal lemah atau tidak ada internet. Coba lagi."
                        tvError.visibility = View.VISIBLE
                        btnLogin.isEnabled = true
                        btnLogin.text = "MASUK SEKARANG"
                    }
                }
            }
        }

        card.addView(title)
        card.addView(subtitle)
        card.addView(etUsername)
        card.addView(etPin)
        card.addView(tvError)
        card.addView(btnLogin)
        root.addView(card)
        scroll.addView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(dp(20) + bars.left, dp(20) + bars.top, dp(20) + bars.right, dp(20) + bars.bottom)
            insets
        }
        setContentView(scroll)
    }

    private fun goToMain() {
        startActivity(Intent(this, MainActivity::class.java))
        finish()
    }
}
