import java.util.Properties

plugins { id("com.android.application") }

/** Made by `npm run build:survey-phone`. */
val web = projectDir.resolve("web")
/** The same folder as for OpenMarks: see its build file. */
val signing = providers.environmentVariable("OPENMARKS_SIGNING").orNull?.let(::File)

// OpenSurvey is OpenMarks' app around another web page, so it has the same code.
android {
    namespace = "au.openmarks"
    compileSdk = 36
    defaultConfig {
        applicationId = "au.opensurvey"
        minSdk = 26
        targetSdk = 36
        versionCode = 3
        versionName = "1.2"
        for ((name, value) in mapOf("NAME" to "OpenSurvey", "SCHEME" to "opensurvey", "THINGS" to "targets", "PORT" to "8090")) buildConfigField("String", name, "\"$value\"")
    }
    buildFeatures { buildConfig = true }
    sourceSets["main"].kotlin.srcDir("../app/src/main/kotlin")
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
    doLast { check(web.resolve("index.html").exists()) { "Run `npm run build:survey-phone` first." } }
}
tasks.named("preBuild") { dependsOn(webBuilt) }

dependencies { implementation("androidx.core:core:1.17.0") }
