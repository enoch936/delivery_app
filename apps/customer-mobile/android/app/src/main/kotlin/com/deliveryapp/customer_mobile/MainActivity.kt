package com.deliveryapp.customer_mobile

import android.os.Bundle
import android.view.WindowManager
import io.flutter.embedding.android.FlutterActivity

class MainActivity : FlutterActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!applicationInfo.flags.and(android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE).equals(0)) {
            // Debug builds keep screenshots/screen recording available for development.
        } else {
            window.setFlags(
                WindowManager.LayoutParams.FLAG_SECURE,
                WindowManager.LayoutParams.FLAG_SECURE
            )
        }
    }
}
