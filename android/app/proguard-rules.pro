# WebRTC 는 JNI/리플렉션으로 클래스와 메서드를 찾으므로 이름을 유지한다.
-keep class org.webrtc.** { *; }
-keepclassmembers class org.webrtc.** { *; }
-dontwarn org.webrtc.**

# osmdroid 는 타일/오버레이 리플렉션을 사용한다.
-keep class org.osmdroid.** { *; }
-dontwarn org.osmdroid.**

# WorkManager uses a Room-generated WorkDatabase_Impl through reflection.
# Keep the generated constructor/class after R8 minification.
-keep class androidx.work.** { *; }
-keepclassmembers class * extends androidx.room.RoomDatabase { <init>(); }
-dontwarn androidx.work.**

# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
