# Android 로컬 빌드 환경(포터블, 관리자 권한 불필요)
#
# 사용법(현재 PowerShell 세션에만 적용):
#   . .\scripts\android-env.ps1
#   pnpm native:apk
#
# 설치 경로는 이 PC 기준이다. 다른 PC에서는 JAVA_HOME/ANDROID_HOME 만 맞추면 된다.

$jdk = "C:\H_PROJECT\tools\jdk21"
$sdk = "C:\H_PROJECT\tools\android-sdk"

if (-not (Test-Path $jdk)) { Write-Warning "JDK를 찾을 수 없습니다: $jdk" }
if (-not (Test-Path $sdk)) { Write-Warning "Android SDK를 찾을 수 없습니다: $sdk" }

$env:JAVA_HOME = $jdk
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$env:PATH = "$jdk\bin;$sdk\platform-tools;$sdk\emulator;$sdk\cmdline-tools\latest\bin;$env:PATH"

Write-Host "JAVA_HOME      = $env:JAVA_HOME"
Write-Host "ANDROID_HOME   = $env:ANDROID_HOME"
Write-Host "다음: pnpm native:apk  (또는 cd android; .\gradlew.bat assembleDebug)"
