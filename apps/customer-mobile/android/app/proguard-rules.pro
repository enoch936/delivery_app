# flutter_secure_storage loads nested callback and cipher classes reflectively.
# Keep its runtime surface while R8 optimizes the rest of the application.
-keep class com.it_nomads.fluttersecurestorage.** { *; }
-keepclassmembers class com.it_nomads.fluttersecurestorage.** { *; }
-dontwarn com.it_nomads.fluttersecurestorage.**
