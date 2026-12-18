package com.whombat.live

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

/**
 * Which app this module is built into: Whombat (runs, approvals, the status widget and work notifications) or Whombat
 * Home (the Home widget and a home's alerts). The config plugin writes it into the app's manifest as
 * `<meta-data android:name="com.whombat.live.product">`; anything else, or nothing, is Whombat. Each app opens only its
 * own links, so every link built here uses the product's own scheme.
 */
enum class LiveProduct(val id: String, val scheme: String) {
  WHOMBAT("whombat", "whombat"),
  HOME("home", "whombat-home"),
  ;

  companion object {
    const val META_PRODUCT = "com.whombat.live.product"

    @Volatile private var cached: LiveProduct? = null

    /** `home` is Whombat Home; anything else is Whombat. */
    fun parse(value: String?): LiveProduct = if (value?.trim() == HOME.id) HOME else WHOMBAT

    fun of(context: Context): LiveProduct =
      cached ?: parse(metaData(context)).also { cached = it }

    /** The scheme of this app's own links (`whombat`, `whombat-home`). */
    fun scheme(context: Context): String = of(context).scheme

    private fun metaData(context: Context): String? =
      runCatching {
        val pm = context.packageManager
        val info =
          if (Build.VERSION.SDK_INT >= 33) {
            pm.getApplicationInfo(context.packageName, PackageManager.ApplicationInfoFlags.of(PackageManager.GET_META_DATA.toLong()))
          } else {
            @Suppress("DEPRECATION")
            pm.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
          }
        info.metaData?.getString(META_PRODUCT)
      }.getOrNull()
  }
}
