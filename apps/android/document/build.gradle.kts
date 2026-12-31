// A page's document for the Android app: the Kotlin that UniFFI writes for
// native/keeper-doc, made at each build and never committed. It is plain JVM
// code, so its tests run on any computer against the crate built for it.
plugins {
    kotlin("jvm") version "2.2.21"
}

kotlin { jvmToolchain(21) }

val crate = rootDir.resolve("../../native/keeper-doc")
val bindings = layout.buildDirectory.dir("bindings")

val hostCrate by tasks.registering(Exec::class) {
    workingDir = crate
    commandLine("cargo", "build", "--locked")
}
val kotlinBindings by tasks.registering(Exec::class) {
    dependsOn(hostCrate)
    inputs.files(fileTree(crate.resolve("src")), crate.resolve("Cargo.lock"), crate.resolve("uniffi.toml"))
    outputs.dir(bindings)
    workingDir = crate
    val library = crate.resolve("target/debug/${System.mapLibraryName("keeper_doc")}").path
    commandLine("cargo", "run", "--locked", "--quiet", "--features", "bindings", "--bin", "bindings", "--", "generate", "--library", library, "--language", "kotlin", "--no-format", "--out-dir", bindings.get().asFile.path)
}
sourceSets.main { kotlin.srcDir(kotlinBindings) }

dependencies {
    // The Android app brings its own build of the same version (`@aar`).
    api("net.java.dev.jna:jna:5.17.0")
    testImplementation(kotlin("test"))
    testImplementation("com.google.code.gson:gson:2.13.2")
}

tasks.test {
    useJUnitPlatform()
    dependsOn(hostCrate)
    systemProperty("jna.library.path", crate.resolve("target/debug").path)
    systemProperty("fixtures", crate.resolve("fixtures").path)
    testLogging { events("passed", "failed") }
}
