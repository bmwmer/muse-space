import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Space (central chat) values are optional: a local space.properties or
// MUSESPACE_URL / MUSESPACE_CLIENT_KEY in the environment. The secret is
// stored obfuscated in BuildConfig, never as plaintext.
val spacePropertiesFile = rootProject.file("space.properties")
val spaceProperties = Properties().apply {
    if (spacePropertiesFile.exists()) {
        spacePropertiesFile.inputStream().use { stream -> load(stream) }
    }
}
val rawSpaceUrl = spaceProperties.getProperty("space.url", "").trim()
    .ifEmpty { System.getenv("MUSESPACE_URL").orEmpty().trim() }
val rawSpaceClientKey = spaceProperties.getProperty("space.clientKey", "").trim()
    .ifEmpty { System.getenv("MUSESPACE_CLIENT_KEY").orEmpty().trim() }
val spaceMask = MessageDigest.getInstance("SHA-256")
    .digest("$rawSpaceUrl|$rawSpaceClientKey|muse-space-vault-v1".toByteArray(Charsets.UTF_8))
fun encodeSpaceSecretHex(plain: String, mask: ByteArray): String {
    if (plain.isEmpty()) return ""
    val bytes = plain.toByteArray(Charsets.UTF_8)
    val sb = StringBuilder(bytes.size * 2)
    for (i in bytes.indices) {
        val salt = ((i * 31 + 17) and 0xFF)
        val enc = ((bytes[i].toInt() and 0xFF) xor
            (mask[i % mask.size].toInt() and 0xFF) xor salt) and 0xFF
        sb.append(String.format("%02x", enc))
    }
    return sb.toString()
}
val spaceMaskHex = spaceMask.joinToString("") { String.format("%02x", it.toInt() and 0xFF) }
val spaceEndpointHex = encodeSpaceSecretHex(rawSpaceUrl, spaceMask)
val spaceClientKeyHex = encodeSpaceSecretHex(rawSpaceClientKey, spaceMask)

// Release signing comes ONLY from environment variables (GitHub Actions
// secrets in CI). The keystore and its passwords never live in this repo.
// Fork: release builds are FAIL-CLOSED — a task whose name contains
// "Release" refuses to run without MUSEDECK_KEYSTORE_PATH instead of
// silently falling back to the debug key. Opt out explicitly with
// MUSEDECK_REQUIRE_RELEASE_SIGNING=0 for a throwaway debug-signed test.
// Debug builds (assembleDebug etc.) never need the keystore.
val releaseKeystorePath: String? = System.getenv("MUSEDECK_KEYSTORE_PATH")?.takeIf { it.isNotBlank() }
val buildingRelease = gradle.startParameter.taskNames.any {
    it.contains("Release", ignoreCase = true)
}
if (buildingRelease && releaseKeystorePath == null &&
    System.getenv("MUSEDECK_REQUIRE_RELEASE_SIGNING") != "0"
) {
    throw GradleException(
        "Release build refused: MUSEDECK_KEYSTORE_PATH is not set, so the " +
            "APK would be signed with the debug key. Export " +
            "MUSEDECK_KEYSTORE_PATH / MUSEDECK_KEYSTORE_PASSWORD / " +
            "MUSEDECK_KEY_PASSWORD (alias default: musedeck), or set " +
            "MUSEDECK_REQUIRE_RELEASE_SIGNING=0 for a throwaway " +
            "debug-signed test build."
    )
}

// Dependensi VPN besar (AAR ics-openvpn + libxray.so) TIDAK masuk git.
// Clone baru / mesin build lain harus mengunduhnya dulu; jalankan skrip
// resmi secara otomatis saat file wajib belum ada, daripada gagal dengan
// pesan ExtractAarTransform yang membingungkan.
val vpnDepsFetch = tasks.register<Exec>("fetchAndroidVpnDeps") {
    workingDir = rootProject.projectDir.parentFile
    commandLine("bash", "scripts/fetch-android-vpn-deps.sh")
}
val vpnDepsMissing = listOf(
    file("libs/icsopenvpn-0.7.55-myst.aar"),
    file("src/main/jniLibs/arm64-v8a/libxray.so"),
    file("src/main/jniLibs/x86_64/libxray.so")
).any { !it.exists() }
if (vpnDepsMissing) {
    tasks.named("preBuild") { dependsOn(vpnDepsFetch) }
}

// Setiap build dapat nomor versi unik: yyMMdd-HHmm + git sha pendek.
// Tampil di footer Setelan, dialog Pembaruan, dan nama file APK, supaya
// build yang terpasang di perangkat selalu bisa dicocokkan.
val buildStamp: String = run {
    val ts = SimpleDateFormat("yyMMdd-HHmm", Locale.US).format(Date())
    val sha = try {
        val p = ProcessBuilder("git", "rev-parse", "--short", "HEAD")
            .redirectErrorStream(true).start()
        val v = p.inputStream.bufferedReader().readText().trim()
        p.waitFor()
        v.ifEmpty { "nogit" }
    } catch (e: Exception) {
        "nogit"
    }
    "$ts.$sha"
}
if (System.getenv("MUSEDECK_REQUIRE_RELEASE_SIGNING") == "1" &&
    releaseKeystorePath == null
) {
    throw GradleException(
        "MUSEDECK_REQUIRE_RELEASE_SIGNING=1 but MUSEDECK_KEYSTORE_PATH is not set. " +
            "Refusing to build a release APK without the release keystore secret."
    )
}

android {
    namespace = "com.musedeck.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.musedeck.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 26
        versionName = "0.5.4"
        buildConfigField("String", "BUILD_STAMP", "\"$buildStamp\"")

        buildConfigField("String", "SPACE_MASK_HEX", "\"$spaceMaskHex\"")
        buildConfigField("String", "SPACE_EP_HEX", "\"$spaceEndpointHex\"")
        buildConfigField("String", "SPACE_CK_HEX", "\"$spaceClientKeyHex\"")

        // Route non-WireGuard (VLESS/OVPN) memakai binary native yang hanya
        // tersedia untuk 2 ABI ini (xray-core Android + hev-socks5-tunnel).
        ndk {
            // Default dua ABI (arm64 phone + x86_64 emulator). Build khusus
            // arm64: ./gradlew assembleDebug -PmusedeckAbi=arm64-v8a
            val abi = (project.findProperty("musedeckAbi") as String?)
                ?.split(",")?.map { it.trim() }?.filter { it.isNotEmpty() }
            abiFilters += (abi ?: listOf("arm64-v8a", "x86_64"))
        }
    }

    packaging {
        jniLibs {
            // Binary xray harus bisa dieksekusi dari nativeLibraryDir.
            useLegacyPackaging = true
        }
    }

    signingConfigs {
        if (releaseKeystorePath != null) {
            create("release") {
                storeFile = file(releaseKeystorePath)
                // The current release keystore is PKCS12; a .jks path
                // still works for anyone building with an old JKS file.
                storeType = System.getenv("MUSEDECK_KEYSTORE_TYPE")
                    ?: if (releaseKeystorePath.endsWith(".jks")) "JKS" else "PKCS12"
                storePassword = System.getenv("MUSEDECK_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("MUSEDECK_KEY_ALIAS") ?: "musedeck"
                keyPassword = System.getenv("MUSEDECK_KEY_PASSWORD")
                // Play Protect / installer modern: skema tanda tangan
                // v2+v3 eksplisit (v1 lama tidak dipakai, minSdk 26).
                enableV1Signing = false
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            signingConfig = if (releaseKeystorePath != null) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
    }

    buildFeatures { buildConfig = true }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // The WireGuard tunnel library uses Java 8+ APIs; desugaring keeps
        // them working on minSdk 26 devices.
        isCoreLibraryDesugaringEnabled = true
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
    lint {
        // Gate kualitas: warning pun menggagalkan build. Tidak ada
        // suppress diam-diam; perbaiki akar masalahnya atau catat
        // pengecualian eksplisit di lint.xml dengan alasan.
        abortOnError = true
        warningsAsErrors = true
        checkReleaseBuilds = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    // Cek pembaruan berkala + notifikasi sopan (opt-in pengguna).
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    // Official WireGuard embeddable tunnel library (Apache-2.0).
    // Latest stable on Maven Central at time of writing; do not downgrade
    // to the 2021 builds.
    implementation("com.wireguard.android:tunnel:1.0.20260102")
    // OpenVPN engine: ics-openvpn 0.7.55 (skeleton, tanpa UI) dikemas sebagai
    // AAR oleh mysteriumnetwork/openvpn_dart; native libs semua ABI ada di dalam.
    implementation(files("libs/icsopenvpn-0.7.55-myst.aar"))
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")

    testImplementation("junit:junit:4.13.2")
    // org.json asli untuk unit test parser rilis (stub Android melempar).
    testImplementation("org.json:json:20240303")
}
