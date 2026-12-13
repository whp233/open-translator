plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// 固定签名：keystore 只来自 CI 注入的环境变量，禁止本地/临时签名（自更新要求同签名覆盖安装）。
// 本地同签构建完全可行，但必须与 CI 用同把 release 私钥：
//   ANDROID_KEYSTORE_PATH / KEY_ALIAS / KEY_STORE_PASSWORD / KEY_PASSWORD 四件套缺一即停，
//   避免「只给路径却缺密码」时 Gradle 静默退回错误签名、编出无法覆盖安装的包。
val ksPath = providers.environmentVariable("ANDROID_KEYSTORE_PATH").orNull
val ksStorePass = providers.environmentVariable("KEY_STORE_PASSWORD").orNull
val ksAlias = providers.environmentVariable("KEY_ALIAS").orNull
val ksKeyPass = providers.environmentVariable("KEY_PASSWORD").orNull
val hasReleaseSign = !ksPath.isNullOrEmpty()
if (hasReleaseSign && (ksStorePass.isNullOrEmpty() || ksAlias.isNullOrEmpty() || ksKeyPass.isNullOrEmpty())) {
    throw GradleException(
        "固定签名不完整：ANDROID_KEYSTORE_PATH 已设置，但 KEY_ALIAS / KEY_STORE_PASSWORD / KEY_PASSWORD 缺失。" +
        "本地同签必须使用与 CI 完全相同的 release keystore；请补齐四件套，或清空 ANDROID_KEYSTORE_PATH 改用 CI 构建。"
    )
}

android {
    namespace = "com.whp233.opentranslator.node"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.whp233.opentranslator.node"
        minSdk = 26
        targetSdk = 36
        versionCode = 4
        versionName = "0.4.0-phone-host"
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

    // 手机主机（P1）：前端静态资源直接引用仓库根 web/，打进 APK assets。
    // 改 web/ 后重新构建即生效，不再手动维护第二份拷贝（assets/web 仅作回退兜底）。
    sourceSets {
        getByName("main") {
            assets.srcDirs("$projectDir/../../web")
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
