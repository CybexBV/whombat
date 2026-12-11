package com.whombat.live

import android.content.Context
import org.json.JSONObject

/**
 * Which box sent a managed push, by the code it carries (`sentBy`): the app writes the person's boxes here when they have
 * more than one (Whombats and homes), so a notification with a preview starts with its box's name, as the web's do.
 * Only names, kept on the phone for pushes that come while the app is closed; with one box the map is empty.
 */
object PushNames {
  private const val PREFS = "com.whombat.live"
  private const val KEY = "pushNames"

  fun save(context: Context, namesJson: String) {
    val clean = runCatching { JSONObject(namesJson).toString() }.getOrDefault("{}")
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, clean).apply()
  }

  fun read(context: Context): Map<String, String> {
    val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return emptyMap()
    return runCatching {
      val json = JSONObject(raw)
      json.keys().asSequence().mapNotNull { key -> json.optString(key).ifBlank { null }?.let { key to it } }.toMap()
    }.getOrDefault(emptyMap())
  }

  /** “Burrow HQ · Mara replied”: the box's name before a preview's title, once, when the code names a box. */
  fun titled(names: Map<String, String>, from: String?, title: String): String {
    val name = from?.let { names[it] }?.trim()?.ifEmpty { null } ?: return title
    return if (title.startsWith("$name · ")) title else "$name · $title"
  }
}
