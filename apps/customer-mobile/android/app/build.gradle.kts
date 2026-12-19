plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val releaseStoreFile = System.getenv("CUSTOMER_ANDROID_KEYSTORE_PATH")
val releaseStorePassword = System.getenv("CUSTOMER_ANDROID_STORE_PASSWORD")
val releaseKeyAlias = System.getenv("CUSTOMER_ANDROID_KEY_ALIAS")
val releaseKeyPassword = System.getenv("CUSTOMER_ANDROID_KEY_PASSWORD")
val debugKeySelected = releaseKeyAlias.equals("androiddebugkey", ignoreCase = true) ||
    releaseStoreFile?.lowercase()?.replace('\\', '/')?.endsWith("/debug.keystore") == true
val releaseSigningConfigured = listOf(
    releaseStoreFile,
    releaseStorePassword,
    releaseKeyAlias,
    releaseKeyPassword,
).all { !it.isNullOrBlank() } &&
    file(releaseStoreFile.orEmpty()).isFile &&
    !debugKeySelected

val releaseTaskRequested = gradle.startParameter.taskNames.any {
    it.endsWith("bundleRelease") || it.endsWith("assembleRelease")
}
if (releaseTaskRequested && !releaseSigningConfigured) {
    throw GradleException(
        "Set CUSTOMER_ANDROID_KEYSTORE_PATH, CUSTOMER_ANDROID_STORE_PASSWORD, " +
            "CUSTOMER_ANDROID_KEY_ALIAS, and CUSTOMER_ANDROID_KEY_PASSWORD to build a Play release."
    )
}

android {
    namespace = "com.deliveryapp.customer_mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = "28.2.13676358"

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.deliveryapp.customer_mobile"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (releaseSigningConfigured) {
            create("release") {
                storeFile = rootProject.file(releaseStoreFile!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            signingConfig = if (releaseSigningConfigured) {
                signingConfigs.getByName("release")
            } else {
                null
            }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
