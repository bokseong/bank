import java.security.KeyStore
import java.security.MessageDigest

plugins {
    id("com.android.application")
    id("com.google.gms.google-services")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val releaseStore = System.getenv("COLLECTOR_STORE_FILE")
val signingPassword = System.getenv("COLLECTOR_STORE_PASSWORD")

android {
    namespace = "kr.hsbokseong.bank_collector"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "kr.hsbokseong.bank_collector"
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
        create("collectorRelease") {
            storeFile = releaseStore?.let { file(it) }
            storeType = "PKCS12"
            keyAlias = "collector-release"
            storePassword = signingPassword
            keyPassword = signingPassword
        }
    }
    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("collectorRelease")
        }
    }
}

tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    doFirst {
        require(!releaseStore.isNullOrBlank() && !signingPassword.isNullOrBlank()) {
            "Set COLLECTOR_STORE_FILE and COLLECTOR_STORE_PASSWORD for a signed release."
        }
        val store = KeyStore.getInstance("PKCS12")
        file(releaseStore!!).inputStream().use { store.load(it, signingPassword!!.toCharArray()) }
        val fingerprint = MessageDigest.getInstance("SHA-256")
            .digest(store.getCertificate("collector-release").encoded).joinToString(":") { "%02X".format(it) }
        require(fingerprint == "AE:B2:7F:69:24:D5:83:1D:2A:41:54:61:86:8F:3B:31:4D:D2:BD:8F:46:A4:87:F9:7F:E8:8B:91:0E:C1:BD:28") {
            "Release certificate differs from the registered Android passkey signer."
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

dependencies {
    implementation(platform("com.google.firebase:firebase-bom:35.2.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("androidx.credentials:credentials:1.6.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.6.0")
    implementation("com.google.firebase:firebase-functions")
    implementation("com.google.cloud:recaptcha-password-check-helpers:1.0.10") {
        exclude(group = "com.google.guava", module = "guava")
    }
    implementation("com.google.guava:guava:33.4.8-android")
    // Guava already provides ListenableFuture for AndroidX.
    implementation("com.google.guava:listenablefuture:9999.0-empty-to-avoid-conflict-with-guava")
    implementation("com.google.firebase:firebase-appcheck-recaptcha")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
}

flutter {
    source = "../.."
}
