plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// 固定签名：keystore 只来自 CI 注入的环境变量，禁止本地/临时签名（自更新要求同签名覆盖安装）。
val ksPath = providers.environmentVariable("ANDROID_KEYSTORE_PATH").orNull
val ksStorePass = providers.environmentVariable("KEY_STORE_PASSWORD").orNull
val ksAlias = providers.environmentVariable("KEY_ALIAS").orNull
val ksKeyPass = providers.environmentVariable("KEY_PASSWORD").orNull
val hasReleaseSign = !ksPath.isNullOrEmpty()

android {
    namespace = "com.whp233.opentranslator.node"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.whp233.opentranslator.node"
        minSdk = 26
        targetSdk = 36
        versionCode = 6
        versionName = "0.5.0"
        ndk { abiFilters += "arm64-v8a" }
    }

    signingConfigs {
        create("release") {
            if (hasReleaseSign) {
                storeFile = file(ksPath!!)
                storePassword = ksStorePass
                keyAlias = ksAlias
                keyPassword = ksKeyPass
                enableV1Signing = false
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (hasReleaseSign) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        debug {
            // CI 里设了固定 keystore 时 debug 也同签名，方便覆盖安装；本地缺省走默认 debug 签名。
            if (hasReleaseSign) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true; buildConfig = true } // NodeHttpServer 引用 BuildConfig.VERSION_NAME，AGP 8 默认不再生成
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.10.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.6")
    // 与 Termux 版 Python worker 同协议的极简 HTTP 服务（历史稳定，避开反射重型框架）
    implementation("org.nanohttpd:nanohttpd:2.3.1")
    // ONNX Runtime Android（M2/M3 接入 detect/inpaint；与 PC worker 的 Python onnxruntime 1.32.0 同版本对齐）
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.32.0")
    // 扫码配对（zxing 内嵌扫描 Activity，不依赖 Google Play Services）
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
}
