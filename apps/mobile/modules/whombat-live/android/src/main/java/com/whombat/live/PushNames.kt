package com.whombat.live

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Which box sent a managed push, by the code it carries (`sentBy`): the app writes the person's boxes here when they have
 * more than one (Whombats and homes), so a notification with a preview starts with its box's name, as the web's do.
 * Names and personal marks stay on the phone for pushes while the app is closed. With one box both maps are empty. Apart from
 * them, which codes are homes': a home's push without a preview (its own backups, updates and box problems) then says a
 * home's words, not a Whombat's.
 */
object PushNames {
  private const val PREFS = "com.whombat.live"
  private const val KEY = "pushNames"

  private const val MARKS_KEY = "pushMarks"
  private const val HOMES_KEY = "pushHomes"

  fun save(context: Context, namesJson: String, marksJson: String = "{}") {
    fun clean(value: String) = runCatching { JSONObject(value).toString() }.getOrDefault("{}")
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .putString(KEY, clean(namesJson))
      .putString(MARKS_KEY, clean(marksJson))
      .apply()
  }

  fun clear(context: Context) {
    val edit = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
    clearSenders(edit::remove)
    edit.apply()
  }

  internal fun clearSenders(remove: (String) -> Unit) {
    remove(KEY)
    remove(MARKS_KEY)
    remove(HOMES_KEY)
  }

  internal fun mark(context: Context, push: ManagedPush, homeIcon: Boolean): PushMark? =
    privateMark(push, homeIcon) {
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(MARKS_KEY, null)
    }

  internal fun privateMark(push: ManagedPush, homeIcon: Boolean, read: () -> String?): PushMark? {
    if (homeIcon || push.title == null || push.from == null) return null
    val raw = read() ?: return null
    return runCatching { JSONObject(raw).optJSONObject(push.from)?.let { PushMark.parse(it) } }.getOrNull()
  }

  fun read(context: Context): Map<String, String> {
    val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return emptyMap()
    return runCatching {
      val json = JSONObject(raw)
      json.keys().asSequence().mapNotNull { key -> json.optString(key).ifBlank { null }?.let { key to it } }.toMap()
    }.getOrDefault(emptyMap())
  }

  /** Which codes are homes' (a JSON array): a home's push without a preview reads as a home's, with one box too. */
  fun saveHomes(context: Context, codesJson: String) {
    val clean = runCatching { JSONArray(codesJson).toString() }.getOrDefault("[]")
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(HOMES_KEY, clean).apply()
  }

  fun readHomes(context: Context): Set<String> {
    val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(HOMES_KEY, null) ?: return emptySet()
    return runCatching {
      val json = JSONArray(raw)
      (0 until json.length()).mapNotNull { json.optString(it).ifBlank { null } }.toSet()
    }.getOrDefault(emptySet())
  }

  /** Home always uses its own mark. The original app may still get a known home's alerts, including previews. */
  fun homeIcon(homeApp: Boolean, homes: Set<String>, from: String?): Boolean =
    homeApp || (from != null && from in homes)

  /** Whether a push without a preview came from one of the person's homes. */
  fun fromHome(homes: Set<String>, from: String?, preview: Boolean): Boolean =
    !preview && from != null && from in homes

  /**
   * Whether a push reads as a home's (its title, its line without a preview, its lock-screen version): always in Whombat
   * Home, where every push is a home's; in Whombat only one without a preview from a code marked as a home's.
   */
  fun readsAsHome(homeApp: Boolean, homes: Set<String>, from: String?, preview: Boolean): Boolean =
    homeApp || fromHome(homes, from, preview)

  /** A home's push without a preview: the home's name when the person has more than one box, else `fallback`. */
  fun homeTitle(names: Map<String, String>, from: String?, fallback: String): String =
    from?.let { names[it] }?.trim()?.ifEmpty { null } ?: fallback

  /** “Burrow HQ · Mara replied”: the box's name before a preview's title, once, when the code names a box. */
  fun titled(names: Map<String, String>, from: String?, title: String): String {
    val name = from?.let { names[it] }?.trim()?.ifEmpty { null } ?: return title
    return if (title.startsWith("$name · ")) title else "$name · $title"
  }
}
