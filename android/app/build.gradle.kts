plugins {
    id("com.android.application")
}

android {
    namespace = "com.deviceguardian.agent"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.deviceguardian.agent"
        minSdk = 26 // Android 8.0: covers ~97% of phones in use
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true // BuildConfig.DEBUG: debug builds may use http:// on your home network
        viewBinding = true // typed access to the views in res/layout
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("com.google.android.material:material:1.13.0")
    implementation("androidx.work:work-runtime-ktx:2.11.0")
    // Optional instant commands (Push.kt). Only messaging: no analytics.
    implementation("com.google.firebase:firebase-messaging:26.0.3")

    testImplementation("junit:junit:4.13.2")
    // android.jar only contains stubs for org.json; unit tests need the real thing.
    testImplementation("org.json:json:20250517")
}
