package com.whombat.live

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews

/**
 * The Whombat Home widget: the person's favourites on one Home box (four, or eight when the widget is tall) with their
 * states, and All lights off. It draws only what the app last saved (`HomeWidgetStore`) and never reads anything
 * itself. A tap opens the app with its tile's link; the app does what the tile says in the person's own session with
 * the Home box, which only the app holds. RemoteViews only, like the status widget, so the APK brings no UI runtime.
 */
class WhombatHomeWidgetProvider : AppWidgetProvider() {
  override fun onReceive(context: Context, intent: Intent) {
    super.onReceive(context, intent)
    when (intent.action) {
      ACTION_EXPIRE,
      Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_MY_PACKAGE_REPLACED,
      -> refreshAll(context)
    }
  }

  override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
    val nowMs = System.currentTimeMillis()
    val snapshot = HomeWidgetStore.read(context)
    for (id in appWidgetIds) {
      appWidgetManager.updateAppWidget(
        id,
        buildViews(context, snapshot, appWidgetManager.getAppWidgetOptions(id), nowMs),
      )
    }
    scheduleExpiry(context, snapshot, nowMs)
  }

  override fun onDisabled(context: Context) {
    super.onDisabled(context)
    cancelExpiry(context)
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle,
  ) {
    appWidgetManager.updateAppWidget(
      appWidgetId,
      buildViews(context, HomeWidgetStore.read(context), newOptions, System.currentTimeMillis()),
    )
  }

  companion object {
    private const val REQUEST_BASE = 4300
    private const val EXPIRE_REQUEST_CODE = 4299
    internal const val ACTION_EXPIRE = "com.whombat.live.ACTION_HOME_WIDGET_EXPIRE"
    /** Widgets at least this tall (dp) show eight favourites, shorter ones four. */
    private const val TALL_DP = 220

    private val ROWS = intArrayOf(
      R.id.whombat_home_row_0,
      R.id.whombat_home_row_1,
      R.id.whombat_home_row_2,
      R.id.whombat_home_row_3,
    )
    private val TILES = intArrayOf(
      R.id.whombat_home_tile_0,
      R.id.whombat_home_tile_1,
      R.id.whombat_home_tile_2,
      R.id.whombat_home_tile_3,
      R.id.whombat_home_tile_4,
      R.id.whombat_home_tile_5,
      R.id.whombat_home_tile_6,
      R.id.whombat_home_tile_7,
    )
    private val NAMES = intArrayOf(
      R.id.whombat_home_name_0,
      R.id.whombat_home_name_1,
      R.id.whombat_home_name_2,
      R.id.whombat_home_name_3,
      R.id.whombat_home_name_4,
      R.id.whombat_home_name_5,
      R.id.whombat_home_name_6,
      R.id.whombat_home_name_7,
    )
    private val STATES = intArrayOf(
      R.id.whombat_home_state_0,
      R.id.whombat_home_state_1,
      R.id.whombat_home_state_2,
      R.id.whombat_home_state_3,
      R.id.whombat_home_state_4,
      R.id.whombat_home_state_5,
      R.id.whombat_home_state_6,
      R.id.whombat_home_state_7,
    )

    fun refreshAll(context: Context) {
      val manager = AppWidgetManager.getInstance(context) ?: return
      val ids = manager.getAppWidgetIds(ComponentName(context, WhombatHomeWidgetProvider::class.java))
      if (ids.isEmpty()) {
        cancelExpiry(context)
        return
      }
      val nowMs = System.currentTimeMillis()
      val snapshot = HomeWidgetStore.read(context)
      for (id in ids) {
        manager.updateAppWidget(id, buildViews(context, snapshot, manager.getAppWidgetOptions(id), nowMs))
      }
      scheduleExpiry(context, snapshot, nowMs)
    }

    /** Draws the widget again as its shared view runs out, whether or not the app is running then. */
    private fun scheduleExpiry(context: Context, snapshot: HomeWidgetSnapshot?, nowMs: Long) {
      val at = snapshot?.expiresAt
      if (snapshot == null || at == null || at <= nowMs || snapshot.tiles.isEmpty()) {
        cancelExpiry(context)
        return
      }
      val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      val pending = expireIntent(context, PendingIntent.FLAG_UPDATE_CURRENT) ?: return
      runCatching {
        // Plain RTC doesn't wake a sleeping phone: Android delivers it as the phone wakes, before the widget is seen.
        alarmManager.set(AlarmManager.RTC, at, pending)
      }
    }

    private fun cancelExpiry(context: Context) {
      val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      val pending = expireIntent(context, PendingIntent.FLAG_NO_CREATE) ?: return
      runCatching { alarmManager.cancel(pending) }
      pending.cancel()
    }

    private fun expireIntent(context: Context, flags: Int): PendingIntent? {
      val intent = Intent(context, WhombatHomeWidgetProvider::class.java).setAction(ACTION_EXPIRE)
      return PendingIntent.getBroadcast(context, EXPIRE_REQUEST_CODE, intent, flags or PendingIntent.FLAG_IMMUTABLE)
    }

    /** How many favourites fit: eight in a tall widget, four otherwise. */
    internal fun tilesFor(options: Bundle?): Int {
      val tall = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0) ?: 0
      return if (tall >= TALL_DP) 8 else 4
    }

    private fun buildViews(
      context: Context,
      snapshot: HomeWidgetSnapshot?,
      options: Bundle?,
      nowMs: Long,
    ): RemoteViews {
      val views = RemoteViews(context.packageName, R.layout.whombat_home_widget)
      if (snapshot == null) {
        val words = LiveLocale.localized(context)
        views.setTextViewText(R.id.whombat_home_box_name, words.getString(R.string.whombat_home_widget_label))
        views.setTextViewText(R.id.whombat_home_empty, words.getString(R.string.whombat_home_widget_empty))
        views.setViewVisibility(R.id.whombat_home_empty, View.VISIBLE)
        views.setViewVisibility(R.id.whombat_home_lights_off, View.GONE)
        for (row in ROWS) views.setViewVisibility(row, View.GONE)
        views.setOnClickPendingIntent(
          R.id.whombat_home_root,
          linkIntent(context, "${LiveProduct.scheme(context)}://", REQUEST_BASE),
        )
        return views
      }
      views.setTextViewText(R.id.whombat_home_box_name, snapshot.boxName)
      views.setOnClickPendingIntent(R.id.whombat_home_header, linkIntent(context, snapshot.open, REQUEST_BASE))
      views.setTextViewText(R.id.whombat_home_lights_off, snapshot.lightsOff.name)
      views.setContentDescription(
        R.id.whombat_home_lights_off,
        listOf(snapshot.lightsOff.name, snapshot.lightsOff.hint).filter { it.isNotEmpty() }.joinToString(". "),
      )
      views.setViewVisibility(R.id.whombat_home_lights_off, View.VISIBLE)
      views.setOnClickPendingIntent(
        R.id.whombat_home_lights_off,
        linkIntent(context, snapshot.lightsOff.url, REQUEST_BASE + 1),
      )

      val shown = snapshot.tilesAt(nowMs).take(tilesFor(options))
      views.setViewVisibility(R.id.whombat_home_empty, if (shown.isEmpty()) View.VISIBLE else View.GONE)
      views.setTextViewText(R.id.whombat_home_empty, snapshot.empty)
      val rows = if (shown.isEmpty()) 0 else (shown.size + 1) / 2
      for ((i, row) in ROWS.withIndex()) views.setViewVisibility(row, if (i < rows) View.VISIBLE else View.GONE)
      for (i in TILES.indices) {
        val tile = shown.getOrNull(i)
        if (tile == null) {
          views.setViewVisibility(TILES[i], View.INVISIBLE)
          continue
        }
        views.setViewVisibility(TILES[i], View.VISIBLE)
        views.setTextViewText(NAMES[i], tile.name)
        views.setTextViewText(STATES[i], listOfNotNull(tile.state.ifEmpty { null }, tile.place).joinToString(" · "))
        views.setInt(
          TILES[i],
          "setBackgroundResource",
          if (tile.on) R.drawable.whombat_home_tile_on_bg else R.drawable.whombat_home_tile_bg,
        )
        val ink = context.getColor(if (tile.on) R.color.whombat_widget_btnfg else R.color.whombat_widget_ink)
        val mut = context.getColor(if (tile.on) R.color.whombat_widget_btnfg else R.color.whombat_widget_mut)
        views.setTextColor(NAMES[i], ink)
        views.setTextColor(STATES[i], mut)
        views.setContentDescription(
          TILES[i],
          listOfNotNull(tile.name, tile.place, tile.state.ifEmpty { null }, tile.hint.ifEmpty { null })
            .joinToString(", "),
        )
        views.setOnClickPendingIntent(TILES[i], linkIntent(context, tile.url, REQUEST_BASE + 2 + i))
      }
      return views
    }

    /** Opens the app at `url` (the app's own `whombat-home://` link, and only in this app's package). */
    private fun linkIntent(context: Context, url: String, requestCode: Int): PendingIntent {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        .setPackage(context.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      return PendingIntent.getActivity(
        context,
        requestCode,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
  }
}
