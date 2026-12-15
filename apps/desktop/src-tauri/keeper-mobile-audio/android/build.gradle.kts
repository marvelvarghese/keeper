// keeper-meetings KG-13: the Android half of the keeper-mobile-audio plugin,
// a library the app's generated Gradle project includes (tauri-plugin's build
// script wires it in; `:tauri-android` is the Tauri API it writes to
// .tauri/tauri-api). The plugin versions (AGP, Kotlin) are the app's.

import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "ai.sourceplane.keeper.audio"
    compileSdk = 36

    defaultConfig {
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

dependencies {
    // 1.12+: ServiceCompat.startForeground with a service type.
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.6.1")
    implementation(project(":tauri-android"))
}
