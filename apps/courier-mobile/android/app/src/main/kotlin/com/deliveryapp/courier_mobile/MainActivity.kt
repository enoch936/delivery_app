package com.deliveryapp.courier_mobile

import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import android.os.Bundle
import android.os.Debug
import android.view.WindowManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File

class MainActivity : FlutterActivity() {
    private val channelName = "delivery.app/security"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (isDebuggableBuild()) {
            // Debug builds keep screenshots/screen recording available for development.
        } else {
            window.setFlags(
                WindowManager.LayoutParams.FLAG_SECURE,
                WindowManager.LayoutParams.FLAG_SECURE
            )
        }
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, channelName).setMethodCallHandler { call, result ->
            when (call.method) {
                "getSecurityStatus" -> result.success(
                    mapOf(
                        "isDebuggable" to isDebuggableBuild(),
                        "isDebuggerAttached" to Debug.isDebuggerConnected(),
                        "isEmulator" to isEmulator(),
                        "isRootedHint" to isRootedHint(),
                        "isTestKeys" to isTestKeysBuild(),
                    )
                )
                else -> result.notImplemented()
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                "courier_offers",
                "Delivery offers",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Time-sensitive delivery offers that require a fast response"
                enableVibration(true)
                setSound(
                    android.media.RingtoneManager.getDefaultUri(
                        android.media.RingtoneManager.TYPE_NOTIFICATION
                    ),
                    null
                )
            }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private fun isDebuggableBuild(): Boolean {
        return applicationInfo.flags.and(android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
    }

    private fun isTestKeysBuild(): Boolean = Build.TAGS?.contains("test-keys") == true

    private fun isEmulator(): Boolean {
        val fingerprint = Build.FINGERPRINT.lowercase()
        val model = Build.MODEL.lowercase()
        val product = Build.PRODUCT.lowercase()
        val brand = Build.BRAND.lowercase()
        val device = Build.DEVICE.lowercase()
        val manufacturer = Build.MANUFACTURER.lowercase()
        val hardware = Build.HARDWARE.lowercase()
        return fingerprint.startsWith("generic") ||
            fingerprint.contains("vbox") ||
            fingerprint.contains("test-keys") ||
            model.contains("google_sdk") ||
            model.contains("emulator") ||
            model.contains("android sdk built for x86") ||
            manufacturer.contains("genymotion") ||
            product.contains("sdk") ||
            product.contains("emulator") ||
            product.contains("simulator") ||
            brand.startsWith("generic") && device.startsWith("generic") ||
            hardware.contains("goldfish") ||
            hardware.contains("ranchu")
    }

    private fun isRootedHint(): Boolean {
        val suPaths = listOf(
            "/system/bin/su", "/system/xbin/su", "/sbin/su", "/system/su",
            "/system/bin/.ext/.su", "/system/usr/we-need-root/su-backup",
            "/system/xbin/mu", "/data/local/xbin/su", "/data/local/bin/su",
            "/data/local/su", "/su/bin/su"
        )
        if (suPaths.any { File(it).exists() }) return true
        val magisk = listOf("/sbin/.magisk", "/cache/.disable_magisk", "/dev/.magisk.unblock")
        if (magisk.any { File(it).exists() }) return true
        return false
    }
}
