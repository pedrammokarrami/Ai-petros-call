plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

val keystorePath = System.getenv("PETROS_KEYSTORE").orEmpty()
val hasStableKey = keystorePath.isNotBlank() && file(keystorePath).exists()

android {
    namespace = "app.petros.call"
    compileSdk = 34

    defaultConfig {
        applicationId = "app.petros.call"
        minSdk = 26
        targetSdk = 34
        // CI bumps this per run so a new APK installs over the previous one.
        versionCode = System.getenv("PETROS_VERSION_CODE")?.toIntOrNull() ?: 1
        versionName = "1.0.0"
    }

    // Every CI run gets a fresh ephemeral key otherwise, and Android refuses to
    // install an APK over one signed with a different key. The workflow keeps one
    // stable keystore in the android-latest release and signs every APK with it.
    signingConfigs {
        if (hasStableKey) {
            create("stable") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("PETROS_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("PETROS_KEY_ALIAS") ?: "petros"
                keyPassword = System.getenv("PETROS_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            if (hasStableKey) signingConfig = signingConfigs.getByName("stable")
        }
        release {
            isMinifyEnabled = false
            if (hasStableKey) signingConfig = signingConfigs.getByName("stable")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.09.03"))
    implementation("androidx.activity:activity-compose:1.9.2")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.6")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("com.google.zxing:core:3.5.3")
    implementation("com.github.MuntashirAkon:libadb-android:3.1.1")
    implementation("com.github.MuntashirAkon:sun-security-android:1.1")
    implementation("org.conscrypt:conscrypt-android:2.5.3")
    testImplementation("junit:junit:4.13.2")
}
