# 补丁 v6 接入记录：手机扫码取景页重做为竖屏（open-translator-android-ui-v6.zip）

- 日期：2026-12-26
- 来源：外部补丁（`ScanActivity.kt` 新增 + `MainActivity.kt` + `AndroidManifest.xml` + `README_ANDROID_V6.md`）
- 落地分支：`feat/phone-app-v1`
- 结论：**整包采纳**（3 个文件），接口层一行未改

---

## 1. 触发原因（实机截图确认）

上一版 v0.5.0 装到手机上后，扫码页仍是 ZXing 默认的 `CaptureActivity`：**横屏、灰色宽框、细红线**，
与手机端 FilmRol 界面完全不是一套东西（用户实机截图确认）。原因是 v0.5.0 只重做了主页，
扫码仍走 `rememberLauncherForActivityResult(ScanContract())` → ZXing 官方取景页。

## 2. 接入前复核

**v5 → v6 的 MainActivity 差异极小**（19 行），只有三处：

| 改动 | 说明 |
|---|---|
| 去掉 `ScanContract` / `ScanOptions` import，加 `ActivityResultContracts` | ZXing 官方取景页不再使用 |
| `rememberLauncherForActivityResult(ScanContract())` → `ActivityResultContracts.StartActivityForResult()` | 取回 `ScanActivity.EXTRA_QR_TEXT` |
| `openScanner()` | `scanLauncher.launch(Intent(ctx, ScanActivity::class.java))` |

**新增 ScanActivity.kt 的 API 可用性核对**（`compose-bom:2024.10.01` / Kotlin 2.0.21 / zxing-android-embedded 4.3.0）：

| 用到的 API | 结论 |
|---|---|
| `androidx.compose.ui.viewinterop.AndroidView` 承载 `BarcodeView` | ✅ compose ui 已有，无需新依赖 |
| `BarcodeView.decoderFactory` / `decodeContinuous(BarcodeCallback)` / `setTorch` | ✅ zxing-android-embedded 4.3.0 全部提供 |
| `com.google.zxing.BarcodeFormat` / `ResultPoint` | ✅ 由 zxing-android-embedded 传递引入 |
| `clipPath(path, clipOp = ClipOp.Difference) { drawRect(...) }` 圆角镂空暗幕 | ✅ compose ui-graphics 1.7 |
| `Brush.horizontalGradient(colors, startX, endX)` + `drawLine(brush=…)` 扫描光带 | ✅ |
| `rememberInfiniteTransition(label = …)` + `animateFloat` | ✅ |
| `ActivityResultContracts.RequestPermission()` 相机权限 | ✅ activity-compose 1.9.3 |

## 3. 本轮改动

| 位置 | 改动 |
|---|---|
| `feat/phone-app-v1: mobile-node/app/src/main/java/.../ScanActivity.kt` | **新增**：原生 Compose 竖屏取景页 |
| 同分支 `MainActivity.kt` | 扫码入口改走 ScanActivity |
| 同分支 `AndroidManifest.xml` | 注册竖屏 `ScanActivity`；`MainActivity` 也锁定 `screenOrientation="portrait"` |
| 同分支 `app/build.gradle.kts` | versionCode 6 → 7、versionName 0.5.0 → 0.6.0 |

界面要点：圆角镂空暗幕 + 四角暖橙角标 + 平滑渐变扫描光带（替代细红线）+ 顶部关闭/闪光灯 HUD
+ 底部提示胶囊；相机权限按需申请，未授权时给授权按钮。

## 4. 红线复核（对构建产物做的）

- `classes3.dex` 里服务端点仍只有 `/health`、`/detect`、`/inpaint`；
- 四个 dex 扫 `deepseek` / `sk-…`：唯一一处命中是 R8 混淆后的 lambda 类名
  （`&$r8$lambda$mwuwbN5dHSK-0Fbe5dIp0BqyM7o`）撞上正则的**误报**，不是密钥；
- 包内版本字符串 `0.6.0`，且含 `ScanActivity` / `extra_qr_text` / `OPENTRANS` 字符串，
  证明新取景页确实在包里。

## 5. 未验证 / 已知局限

1. **真机未验证**：只做了 CI 编译与包内静态核查，没有在真机上看过竖屏取景页的实际观感
   （相机预览比例、镂空暗幕与光带动画、闪光灯是否真的亮）。
2. **UI 为外部补丁原样落地**：只核对了接口与 API 可用性，未替它做设计判断。
3. **每次出包签名都不同**（CI 现场生成调试密钥），覆盖安装仍需先卸载旧版；
   修法见 `.github/workflows/build-phone-apk.yml` 里的可选固定 keystore 步骤。
