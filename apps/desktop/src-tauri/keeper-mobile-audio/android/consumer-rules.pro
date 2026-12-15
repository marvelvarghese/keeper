# The plugin class is found by name from Rust (register_android_plugin) and
# its @Command methods by reflection: keep them in a minified build.
-keep class ai.sourceplane.keeper.audio.** { *; }
