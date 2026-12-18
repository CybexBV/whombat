package com.whombat.live

import android.content.Context
import org.json.JSONObject

/** One tile of the Whombat Home widget: a favourite or All lights off, with the link its tap opens. */
data class HomeWidgetTile(
  val name: String,
  val place: String?,
  val state: String,
  val on: Boolean,
  val hint: String,
  val url: String,
)

/**
 * What the app last wrote for the Whombat Home widget (`apps/mobile/src/live/homeWidget.ts`): the Home box's name, the
 * person's favourites with their states and the words to show, all in the app's language. The widget draws it as it
 * is and never reads anything itself; a tap opens the link of its tile, which the app checks against this snapshot.
 * Only Whombat Home has the widget, so its links are `whombat-home://homebox/…`.
 */
data class HomeWidgetSnapshot(
  val box: String,
  val boxName: String,
  val open: String,
  val empty: String,
  val tiles: List<HomeWidgetTile>,
  val lightsOff: HomeWidgetTile,
  /**
   * When the snapshot was saved (epoch ms, the phone's clock). A backward clock jump before this moment fails closed
   * for expiring shared views so an old reading cannot be kept alive by moving the clock back.
   */
  val updatedAt: Long = 0L,
  /**
   * When a shared view runs out (epoch ms, the phone's clock), or null for favourites, which don't. From then on the
   * widget shows no tiles, even when the app isn't running to write it again: an old reading must not stay on the home
   * screen as if it were current.
   */
  val expiresAt: Long? = null,
) {
  /** The tiles to draw at `nowMs`: none once the shared view ran out or the clock jumped backward. */
  fun tilesAt(nowMs: Long): List<HomeWidgetTile> = if (expired(nowMs)) emptyList() else tiles

  fun expired(nowMs: Long): Boolean =
    expiresAt != null && (nowMs >= expiresAt || (updatedAt > 0L && nowMs < updatedAt))

  companion object {
    private const val VERSION = 1
    private const val TILES_MAX = 8

    /** Only `<scheme>://homebox/…` links of the app itself: nothing in a snapshot opens anything else, or another app. */
    private fun ownLink(url: String, scheme: String): Boolean = url.startsWith("$scheme://homebox/")

    private fun tile(obj: JSONObject?, scheme: String): HomeWidgetTile? {
      obj ?: return null
      val name = obj.optString("name").trim()
      val url = obj.optString("url").trim()
      if (name.isEmpty() || !ownLink(url, scheme)) return null
      return HomeWidgetTile(
        name = name,
        place = obj.optString("place").trim().takeIf { it.isNotEmpty() && !obj.isNull("place") },
        state = obj.optString("state").trim(),
        on = obj.optBoolean("on", false),
        hint = obj.optString("hint").trim(),
        url = url,
      )
    }

    /** The snapshot, with only links in this app's own `scheme`; null when it isn't one. */
    fun parse(json: String, scheme: String): HomeWidgetSnapshot? {
      val obj = runCatching { JSONObject(json) }.getOrNull() ?: return null
      if (obj.optInt("v", 0) != VERSION) return null
      val box = obj.optString("box").trim()
      val boxName = obj.optString("boxName").trim()
      val open = obj.optString("open").trim()
      val lightsOff = tile(obj.optJSONObject("lightsOff"), scheme) ?: return null
      if (box.isEmpty() || boxName.isEmpty() || !ownLink(open, scheme)) return null
      val list = obj.optJSONArray("tiles") ?: return null
      val tiles = (0 until minOf(list.length(), TILES_MAX)).mapNotNull { tile(list.optJSONObject(it), scheme) }
      return HomeWidgetSnapshot(
        box = box,
        boxName = boxName,
        open = open,
        empty = obj.optString("empty").trim(),
        tiles = tiles,
        lightsOff = lightsOff,
        updatedAt = obj.optLong("updatedAt", 0L).coerceAtLeast(0L),
        expiresAt = obj.optLong("expiresAt", 0L).takeIf { it > 0L },
      )
    }
  }
}

/**
 * The Whombat Home widget's snapshot, in the app's own private storage (no other app reads its key). Only Whombat Home
 * keeps one: in Whombat, which has no Home widget, nothing is saved or read back (a clear still clears).
 */
object HomeWidgetStore {
  private const val PREFS = "com.whombat.live.widget"
  private const val KEY = "home"

  /** Whether this app has the Home widget: only Whombat Home. */
  internal fun hasWidget(product: LiveProduct): Boolean = product == LiveProduct.HOME

  @Synchronized
  fun save(context: Context, json: String): Boolean {
    if (!hasWidget(LiveProduct.of(context))) return false
    if (HomeWidgetSnapshot.parse(json, LiveProduct.scheme(context)) == null) return false
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    if (prefs.getString(KEY, null) == json) return false
    prefs.edit().putString(KEY, json).apply()
    WhombatHomeWidgetProvider.refreshAll(context)
    return true
  }

  /** Forgets the snapshot; with `box`, only when it is that Home box's. */
  @Synchronized
  fun clear(context: Context, box: String?): Boolean {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val existing = prefs.getString(KEY, null) ?: return false
    val only = box?.trim().orEmpty()
    if (only.isNotEmpty()) {
      val current = HomeWidgetSnapshot.parse(existing, LiveProduct.scheme(context))
      if (current != null && current.box != only) return false
    }
    prefs.edit().remove(KEY).apply()
    WhombatHomeWidgetProvider.refreshAll(context)
    return true
  }

  @Synchronized
  fun raw(context: Context): String? =
    if (!hasWidget(LiveProduct.of(context))) null
    else context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)

  fun read(context: Context): HomeWidgetSnapshot? =
    raw(context)?.let { HomeWidgetSnapshot.parse(it, LiveProduct.scheme(context)) }
}
