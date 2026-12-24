import java.util.Properties

plugins { id("com.android.application") }

/** Made by `npm run build:phone`. */
val web = rootProject.file("web")
/** A folder with openmarks.jks and signing.properties (password=...). Every version has to be signed with the same key to install over the last. */
val signing = providers.environmentVariable("OPENMARKS_SIGNING").orNull?.let(::File)

android {
    namespace = "au.openmarks"
    compileSdk = 36
    defaultConfig {
        applicationId = "au.openmarks"
        minSdk = 26
        targetSdk = 36
        versionCode = 7
        versionName = "1.6"
        // What the code shared with OpenSurvey calls this app.
        for ((name, value) in mapOf("NAME" to "OpenMarks", "SCHEME" to "openmarks", "THINGS" to "marks", "PORT" to "8080")) buildConfigField("String", name, "\"$value\"")
    }
    buildFeatures { buildConfig = true }
    sourceSets["main"].assets.srcDir(web)
    signingConfigs {
        if (signing != null) create("release") {
            val word = Properties().apply { File(signing, "signing.properties").inputStream().use(::load) }.getProperty("password")
            storeFile = File(signing, "openmarks.jks")
            storePassword = word
            keyAlias = "openmarks"
            keyPassword = word
        }
    }
    buildTypes { release { signingConfig = signingConfigs.findByName("release") } }
    lint { checkReleaseBuilds = false }
}

val webBuilt = tasks.register("webBuilt") {
    doLast { check(web.resolve("index.html").exists()) { "Run `npm run build:phone` first." } }
}
tasks.named("preBuild") { dependsOn(webBuilt) }

dependencies {
    implementation("androidx.core:core:1.17.0")
    testImplementation("junit:junit:4.13.2")
    // Android's own is left out of tests that run on a computer.
    testImplementation("org.json:json:20250517")
}
