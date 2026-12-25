# What R8 must leave alone in the app people download. Written into
# android/app/proguard-rules.pro by plugins/withAndroidSmallApk.js.
#
# R8 removes classes nobody calls. It cannot see a call made by name: from
# JavaScript, from C++, from Rust, from the manifest, or through reflection. Such
# a class disappears without an error at build time and the feature fails on the
# phone, so everything below is kept whole. The room is won elsewhere: androidx,
# Google's libraries, Kotlin, CameraX, OkHttp and the parts nobody uses.

# Names stay as they are. Expo, Gson, JNA and the passkey code read class and
# field names while running, notifications already on a phone are stored under
# them, and a crash report names our classes and methods. Its line numbers are
# R8's own: mapping.txt, kept with every community build, gives ours back.
-dontobfuscate
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions,SourceFile,LineNumberTable

# Expo's modules, Veil's own ones, and the passkey module, whose requests and
# answers Gson fills in field by field.
-keep class expo.modules.** { *; }
-keep class xyz.veil.wallet.** { *; }

# Passkeys. The providers are found by a name in the manifest, and
# scripts/apk-dangling-refs.py checks these classes in the finished APK.
-keep class androidx.credentials.** { *; }
-dontwarn androidx.credentials.**
-dontwarn android.credentials.**

# Rust, reached through JNA: the private-payment prover (uniffi.spp_native) and,
# if it ever comes back, WalletConnect Pay (uniffi.yttrium_wcpay).
-keep class com.sun.jna.** { *; }
-keep class uniffi.** { *; }
-dontwarn java.awt.**
-dontwarn com.sun.jna.**

# React Native libraries with C++ or with lookups by name.
-keep class com.swmansion.** { *; }
-keep class com.reactnativekeyboardcontroller.** { *; }
-keep class com.horcrux.svg.** { *; }
-keep class com.th3rdwave.safeareacontext.** { *; }
-keep class com.reactnativecommunity.** { *; }
-keep class com.walletconnect.reactnativemodule.** { *; }
-keep class org.linusu.** { *; }
-keep class io.sentry.react.** { *; }
-keep class com.facebook.react.modules.statusbar.StatusBarModule { *; }

# The web page of a dApp calls these.
-keepclassmembers class * {
  @android.webkit.JavascriptInterface <methods>;
}

# The code reader of the camera, looked up by name in expo-camera.
-keep class com.google.mlkit.vision.barcode.** { *; }

# Work that Android starts again after a restart, by class name.
-keep class * extends androidx.work.ListenableWorker { <init>(...); }
