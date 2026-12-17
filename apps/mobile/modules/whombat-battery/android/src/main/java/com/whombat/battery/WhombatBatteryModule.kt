package com.whombat.battery

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.roundToInt

/**
 * `WhombatBattery` (Android): the phone's own battery level and whether it charges, read once when asked. The person
 * chose to share it with their Home box (`app.sensors`); the app asks only while it is open and in front. Android keeps
 * the last battery state as a sticky broadcast: reading it registers no receiver, needs no permission and starts
 * nothing in the background. Nothing else about the phone is read.
 */
class WhombatBatteryModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "No React context" }.applicationContext

  override fun definition() = ModuleDefinition {
    Name("WhombatBattery")

    /** `{percent, charging}` as the battery says now; either is null when it doesn't say. Null without a battery. */
    AsyncFunction("read") { runCatching { read(context) }.getOrNull() }
  }

  private fun read(context: Context): Map<String, Any?>? {
    // A null receiver only reads the sticky broadcast: nothing stays registered.
    val intent: Intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return null
    if (!intent.getBooleanExtra(BatteryManager.EXTRA_PRESENT, true)) return null
    val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
    val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
    val percent = if (level >= 0 && scale > 0) ((level * 100f) / scale).roundToInt().coerceIn(0, 100) else null
    val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
    val charging = when (status) {
      BatteryManager.BATTERY_STATUS_CHARGING, BatteryManager.BATTERY_STATUS_FULL -> true
      BatteryManager.BATTERY_STATUS_DISCHARGING, BatteryManager.BATTERY_STATUS_NOT_CHARGING -> false
      else -> null
    }
    return mapOf("percent" to percent, "charging" to charging)
  }
}
