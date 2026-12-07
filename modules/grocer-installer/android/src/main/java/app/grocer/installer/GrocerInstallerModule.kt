package app.grocer.installer

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class BuildProvider : FileProvider()

class GrocerInstallerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("GrocerInstaller")

    AsyncFunction("install") { digest: String, appId: String, version: String, build: String ->
      require(digest.matches(Regex("[a-f0-9]{64}"))) { "Invalid package digest." }
      val activity = requireNotNull(appContext.currentActivity) { "Bring Grocer to the foreground to install." }
      val manager = activity.packageManager
      val apk = File(appContext.cacheDirectory, "grocer-builds/$digest.apk")
      val info = requireNotNull(manager.getPackageArchiveInfo(apk.absolutePath, 0)) { "Android could not read this APK." }
      require(info.packageName == appId && info.versionName == version && info.longVersionCode.toString() == build) {
        "The APK identity or version differs from the catalog."
      }

      if (!manager.canRequestPackageInstalls()) {
        val settings = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
        activity.startActivity(settings)
        "permission"
      } else {
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.packages", apk)
        val intent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(uri, "application/vnd.android.package-archive")
          clipData = ClipData.newRawUri("Grocer release", uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        activity.startActivity(intent)
        "requested"
      }
    }.runOnQueue(Queues.MAIN)
  }
}
