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
 */
data class HomeWidgetSnapshot(
  val box: String,
  val boxName: String,
  val open: String,
  val empty: String,
  val tiles: List<HomeWidgetTile>,
  val lightsOff: HomeWidgetTile,
  /**
   * When a shared view runs out (epoch ms, the phone's clock), or null for favourites, which don't. From then on the
   * widget shows no tiles, even when the app isn't running to write it again: an old reading must not stay on the home
   * screen as if it were current.
   */
  val expiresAt: Long? = null,
) {
  /** The tiles to draw at `nowMs`: none once the shared view ran out. */
  fun tilesAt(nowMs: Long): List<HomeWidgetTile> = if (expired(nowMs)) emptyList() else tiles

  fun expired(nowMs: Long): Boolean = expiresAt != null && nowMs >= expiresAt

  companion object {
    private const val VERSION = 1
    private const val TILES_MAX = 8

    /** Only `whombat://homebox/…` links of the app itself: nothing in a snapshot opens anything else. */
    private fun ownLink(url: String): Boolean = url.startsWith("${LiveDisplay.SCHEME}://homebox/")

    private fun tile(obj: JSONObject?): HomeWidgetTile? {
      obj ?: return null
      val name = obj.optString("name").trim()
      val url = obj.optString("url").trim()
      if (name.isEmpty() || !ownLink(url)) return null
      return HomeWidgetTile(
        name = name,
        place = obj.optString("place").trim().takeIf { it.isNotEmpty() && !obj.isNull("place") },
        state = obj.optString("state").trim(),
        on = obj.optBoolean("on", false),
        hint = obj.optString("hint").trim(),
        url = url,
      )
    }

    fun parse(json: String): HomeWidgetSnapshot? {
      val obj = runCatching { JSONObject(json) }.getOrNull() ?: return null
      if (obj.optInt("v", 0) != VERSION) return null
      val box = obj.optString("box").trim()
      val boxName = obj.optString("boxName").trim()
      val open = obj.optString("open").trim()
      val lightsOff = tile(obj.optJSONObject("lightsOff")) ?: return null
      if (box.isEmpty() || boxName.isEmpty() || !ownLink(open)) return null
      val list = obj.optJSONArray("tiles") ?: return null
      val tiles = (0 until minOf(list.length(), TILES_MAX)).mapNotNull { tile(list.optJSONObject(it)) }
      val expiresAt: Long? =
        if (obj.has("expiresAt") && !obj.isNull("expiresAt")) {
          val parsed = obj.optLong("expiresAt", -1L)
          if (parsed > 0L) parsed else 0L
        } else {
          null
        }
      return HomeWidgetSnapshot(
        box = box,
        boxName = boxName,
        open = open,
        empty = obj.optString("empty").trim(),
        tiles = tiles,
        lightsOff = lightsOff,
        expiresAt = expiresAt,
      )
    }
  }
}

/** The Whombat Home widget's snapshot, in the app's own private storage (no other app reads its key). */
object HomeWidgetStore {
  private const val PREFS = "com.whombat.live.widget"
  private const val KEY = "home"

  @Synchronized
  fun save(context: Context, json: String): Boolean {
    if (HomeWidgetSnapshot.parse(json) == null) return false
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
      val current = HomeWidgetSnapshot.parse(existing)
      if (current != null && current.box != only) return false
    }
    prefs.edit().remove(KEY).apply()
    WhombatHomeWidgetProvider.refreshAll(context)
    return true
  }

  @Synchronized
  fun raw(context: Context): String? =
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)

  fun read(context: Context): HomeWidgetSnapshot? = raw(context)?.let { HomeWidgetSnapshot.parse(it) }
}
