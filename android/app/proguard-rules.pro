# Keep kotlinx.serialization models
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.youtubenotifier.app.data.**$$serializer { *; }
-keepclassmembers class com.youtubenotifier.app.data.** {
    *** Companion;
}
-keepclasseswithmembers class com.youtubenotifier.app.data.** {
    kotlinx.serialization.KSerializer serializer(...);
}
