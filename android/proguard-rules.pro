# Called from native code (pdfreader.cpp) by name: R8 must keep them.
-keep class expo.modules.pdfreader.RangeSource { *; }
-keep class * extends expo.modules.pdfreader.RangeSource { *; }
-keepclasseswithmembernames class expo.modules.pdfreader.** {
  native <methods>;
}

# Play Integrity is called by reflection (PlayIntegrity.kt) when the app
# includes it: keep what is looked up by name.
-keep class com.google.android.play.core.integrity.IntegrityManagerFactory { *; }
-keep class com.google.android.play.core.integrity.IntegrityManager { *; }
-keep class com.google.android.play.core.integrity.IntegrityTokenRequest { *; }
-keep class com.google.android.play.core.integrity.IntegrityTokenRequest$Builder { *; }
-keep class com.google.android.play.core.integrity.IntegrityTokenResponse { *; }
-keep class com.google.android.gms.tasks.Task { *; }
-keep class com.google.android.gms.tasks.Tasks { *; }
-dontwarn com.google.android.play.core.integrity.**
