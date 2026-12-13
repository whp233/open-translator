# 本地同签构建（APK）：与 CI 产出同签名，可覆盖安装/自更新。
#
# 前置条件（缺一不可，脚本会逐项检查并停下，不假装成功）：
#   1) JDK 17（java -version 须为 17）
#   2) Android SDK：platforms;android-36 + build-tools;36.0.0，且 local.properties 的 sdk.dir 指向它
#      （或已设置 ANDROID_HOME）
#   3) 与 GitHub Secrets 完全相同的 release keystore：
#        ANDROID_KEYSTORE_PATH / KEY_ALIAS / KEY_STORE_PASSWORD / KEY_PASSWORD
#      这四项必须指向同一把私钥；脚本只检查「是否已设置」，绝不打印值。
#
# 签名为什么必须一致：
#   AppUpdater 是自更新链路（PackageInstaller 覆盖安装要求同签名、同包名）；
#   debug 包在 CI 里也用同一 keystore 签（见 .github/workflows/android-node.yml），
#   本地若换成默认 debug 签名，将来覆盖安装会直接失败且无法静默更新。
#
# 用法（在本目录，PowerShell 7）：
#   $env:ANDROID_KEYSTORE_PATH = "C:\path\to\release.jks"
#   $env:KEY_ALIAS = "..."; $env:KEY_STORE_PASSWORD = "..."; $env:KEY_PASSWORD = "..."
#   ./build-local-signed.ps1            # 默认 assembleDebug（与 CI 同任务、同签名）
#   ./build-local-signed.ps1 -Release   # assembleRelease
param(
  [switch]$Release
)

$ErrorActionPreference = "Stop"

function Fail($msg) { Write-Host "✗ $msg" -ForegroundColor Red; exit 1 }

# 1) JDK 17
$javaVer = (& java -version 2>&1 | Select-Object -First 1)
if ($LASTEXITCODE -ne 0) { Fail "未找到 java，请先安装 JDK 17" }
if ($javaVer -notmatch '"17') { Fail "需要 JDK 17，当前: $javaVer" }
Write-Host "✓ JDK: $javaVer"

# 2) Android SDK
$sdkDir = $null
if (Test-Path "$PSScriptRoot\local.properties") {
  $line = Get-Content "$PSScriptRoot\local.properties" | Where-Object { $_ -match '^sdk\.dir=' } | Select-Object -First 1
  if ($line) { $sdkDir = ($line -replace '^sdk\.dir=', '').Trim() -replace '\\\\', '\' }
}
if (-not $sdkDir -and $env:ANDROID_HOME) { $sdkDir = $env:ANDROID_HOME }
if (-not $sdkDir -and $env:ANDROID_SDK_ROOT) { $sdkDir = $env:ANDROID_SDK_ROOT }
if (-not $sdkDir -or -not (Test-Path $sdkDir)) {
  Fail "未找到 Android SDK：请安装 platform 36 + build-tools 36.0.0，并在 local.properties 写 sdk.dir，或设置 ANDROID_HOME"
}
if (-not (Test-Path "$sdkDir\platforms\android-36")) {
  Fail "SDK 缺 platforms;android-36（$sdkDir\platforms），请用 sdkmanager 补装后再跑"
}
if (-not (Test-Path "$sdkDir\build-tools\36.0.0")) {
  Fail "SDK 缺 build-tools;36.0.0，请用 sdkmanager 补装后再跑"
}
Write-Host "✓ Android SDK: $sdkDir (platform 36 / build-tools 36.0.0)"

# 3) 固定签名四件套（只检查是否设置，不回显）
$missing = @()
foreach ($name in @("ANDROID_KEYSTORE_PATH", "KEY_ALIAS", "KEY_STORE_PASSWORD", "KEY_PASSWORD")) {
  if (-not [Environment]::GetEnvironmentVariable($name)) { $missing += $name }
}
if ($missing.Count -gt 0) {
  Fail "缺少固定签名环境变量: $($missing -join ', ')。本地同签必须使用与 CI 完全相同的 release keystore；切勿用临时 debug 签名替代。"
}
if (-not (Test-Path $env:ANDROID_KEYSTORE_PATH)) {
  Fail "ANDROID_KEYSTORE_PATH 指向的文件不存在: $env:ANDROID_KEYSTORE_PATH"
}
Write-Host "✓ 固定签名已就绪（ANDROID_KEYSTORE_PATH / KEY_ALIAS / KEY_STORE_PASSWORD / KEY_PASSWORD 均已设置）"

$task = if ($Release) { ":app:assembleRelease" } else { ":app:assembleDebug" }
Write-Host "▶ 开始构建 $task（--no-daemon，与 CI 一致）..."
$env:ANDROID_USER_HOME = if ($env:ANDROID_USER_HOME) { $env:ANDROID_USER_HOME } else { "$PSScriptRoot\.android-user-home" }
New-Item -ItemType Directory -Force -Path $env:ANDROID_USER_HOME | Out-Null
& "$PSScriptRoot\gradlew.bat" $task --no-daemon
if ($LASTEXITCODE -ne 0) { Fail "Gradle 构建失败（退出码 $LASTEXITCODE）" }

$outDir = if ($Release) { "app\build\outputs\apk\release" } else { "app\build\outputs\apk\debug" }
Get-ChildItem "$PSScriptRoot\$outDir\*.apk" | ForEach-Object {
  Write-Host "✓ 已产出: $($_.FullName) ($([math]::Round($_.Length/1MB,1)) MB)"
}
Write-Host "签名与 CI 一致，可覆盖安装；自更新链路（PackageInstaller）不受签名漂移影响。"
