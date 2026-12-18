package com.whombat.updater

import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

internal data class PublishedUpdate(val version: String, val versionCode: Long)

private const val HOME_PACKAGE = "com.whombat.home"

/** An absent selector always means Whombat, in the request and in a reply from an older control. */
internal fun matchesProduct(packageName: String, app: Any?): Boolean = when (packageName) {
  HOME_PACKAGE -> app == "home"
  "com.whombat.mobile" -> app == null || app == "whombat"
  else -> false
}

internal fun updateIcon(packageName: String): String =
  if (packageName == HOME_PACKAGE) "whombat_home_small" else "whombat_live_small"

/** The string resources of the background notification and its channel. */
internal data class UpdateWords(val channel: Int, val description: Int, val title: Int, val body: Int)

/** Each app names itself in its own update notification, so Whombat Home never says “Whombat”. */
internal fun updateWords(packageName: String): UpdateWords =
  if (packageName == HOME_PACKAGE) {
    UpdateWords(
      R.string.whombat_updater_channel,
      R.string.whombat_updater_home_description,
      R.string.whombat_updater_home_title,
      R.string.whombat_updater_body,
    )
  } else {
    UpdateWords(
      R.string.whombat_updater_channel,
      R.string.whombat_updater_description,
      R.string.whombat_updater_title,
      R.string.whombat_updater_body,
    )
  }

/** The background job runs without JavaScript. Validate the response even when we asked for the right app. */
internal fun publishedUpdate(body: String, packageName: String): PublishedUpdate? {
  val apk = JSONObject(body).optJSONObject("android") ?: return null
  if (!matchesProduct(packageName, apk.opt("app"))) return null
  val version = apk.opt("version") as? String ?: return null
  val code = when (val value = apk.opt("versionCode")) {
    is Int -> value.toLong()
    is Long -> value
    else -> return null
  }
  // Match the build numbers in app.config.cjs. A bogus number mustn't suppress future notifications.
  val parts = Regex("""(\d{1,4})\.(\d{1,3})\.(\d{1,3})(?:[-+].*)?""").matchEntire(version)?.groupValues ?: return null
  if (code !in 1..Int.MAX_VALUE.toLong() || version.length > 40) return null
  if (code != parts[1].toLong() * 1_000_000 + parts[2].toLong() * 1_000 + parts[3].toLong()) return null
  return PublishedUpdate(version, code)
}

/** A single signer may rotate forward from the installed key. Multiple signers must match exactly. */
internal fun <T> signedLikeUs(current: Set<T>, incoming: Set<T>, lineage: Set<T>): Boolean {
  if (current.isEmpty() || incoming.isEmpty()) return false
  if (incoming == current) return true
  return current.size == 1 && incoming.size == 1 && current.single() in lineage
}

/** Both products use the same release signer. Only this package and the promised newer build may pass. */
internal fun matchesBuild(
  installedPackage: String,
  installedCode: Long,
  packageName: String,
  code: Long,
  expectedCode: Long,
): Boolean = packageName == installedPackage && code == expectedCode && code > installedCode

/** Only the exact bytes whose package, version and signer were checked can reach the installer. */
internal class VerifiedUpdate(private val apk: File, private val sha256: String) {
  private val canonical = apk.canonicalFile

  fun matches(file: File): Boolean =
    file == apk && file.isFile && file.canonicalFile == canonical && hashOf(file) == sha256
}

internal fun hashOf(file: File): String {
  val digest = MessageDigest.getInstance("SHA-256")
  file.inputStream().use { input ->
    val buffer = ByteArray(64 * 1024)
    while (true) {
      val n = input.read(buffer)
      if (n < 0) break
      digest.update(buffer, 0, n)
    }
  }
  return hex(digest.digest())
}

internal fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
