// The editor trial on Android (keeper-phones KZ-7). Not for a store: its id
// ends in `.trial`, so the real app's id is still to be chosen.
plugins {
    id("com.android.application")
    kotlin("android")
    kotlin("plugin.compose")
}

val crate = rootDir.resolve("../../native/keeper-doc")
val jni = layout.buildDirectory.dir("jni")
// The phones, and the emulator on a computer.
val targets = mapOf("arm64-v8a" to "aarch64-linux-android", "x86_64" to "x86_64-linux-android")

android {
    namespace = "ai.sourceplane.keeper"
    compileSdk = 36
    ndkVersion = "27.2.12479018"
    defaultConfig {
        applicationId = "ai.sourceplane.keeper.trial"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "0.1"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        ndk { abiFilters += targets.keys }
    }
    buildFeatures { compose = true }
    // The page with every block, to try the editor on without an account.
    sourceSets["main"].assets.srcDir(crate.resolve("fixtures"))
    packaging { jniLibs.useLegacyPackaging = false }
}

kotlin { jvmToolchain(21) }

/** The crate for each of the phones, small, where the app takes its libraries from. */
abstract class CrateForAndroid : DefaultTask() {
    @get:InputDirectory
    abstract val crate: DirectoryProperty

    @get:Input
    abstract val targets: MapProperty<String, String>

    @get:Input
    abstract val ndk: Property<String>

    @get:OutputDirectory
    abstract val into: DirectoryProperty

    @get:Inject
    abstract val exec: ExecOperations

    @TaskAction
    fun build() {
        val clang = File(ndk.get()).resolve("toolchains/llvm/prebuilt").listFiles()!!.single().resolve("bin")
        for ((abi, target) in targets.get()) {
            val name = "CARGO_TARGET_${target.uppercase().replace('-', '_')}"
            exec.exec {
                workingDir = crate.get().asFile
                environment("${name}_LINKER", clang.resolve("${target}29-clang").path)
                // libopus (the recorder's) is built with the NDK's cmake toolchain.
                environment("ANDROID_NDK_HOME", ndk.get())
                environment("ANDROID_PLATFORM", "android-29")
                // Newer phones have pages of 16 KB.
                environment("${name}_RUSTFLAGS", "-C link-arg=-Wl,-z,max-page-size=16384")
                commandLine("cargo", "build", "--locked", "--release", "--lib", "--target", target)
            }
            val out = into.get().asFile.resolve(abi).apply { mkdirs() }
            crate.get().asFile.resolve("target/$target/release/libkeeper_doc.so").copyTo(out.resolve("libkeeper_doc.so"), overwrite = true)
        }
    }
}
val crateForAndroid by tasks.registering(CrateForAndroid::class) {
    crate = rootDir.resolve("../../native/keeper-doc")
    targets = mapOf("arm64-v8a" to "aarch64-linux-android", "x86_64" to "x86_64-linux-android")
    ndk = android.ndkDirectory.path
    into = jni
    // Cargo knows best what has changed.
    outputs.upToDateWhen { false }
}
androidComponents.onVariants { it.sources.jniLibs?.addGeneratedSourceDirectory(crateForAndroid, CrateForAndroid::into) }

dependencies {
    implementation(project(":document")) { exclude(group = "net.java.dev.jna") }
    implementation("net.java.dev.jna:jna:5.17.0@aar")
    implementation(platform("androidx.compose:compose-bom:2025.10.01"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    // The live connection an answer comes on: Android has none of its own.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    androidTestImplementation(platform("androidx.compose:compose-bom:2025.10.01"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test:runner:1.7.0")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
