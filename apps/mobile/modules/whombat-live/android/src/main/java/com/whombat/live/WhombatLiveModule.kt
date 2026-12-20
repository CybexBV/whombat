package com.whombat.live

import android.content.Context
import android.content.Intent
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

/**
 * `WhombatLive` (Android): live activities as ongoing Live Update notifications, driven by the app's
 * realtime updates (`upsert` / `end`) and by FCM data pushes (`WhombatMessagingService`). The JavaScript
 * side is `modules/whombat-live/index.ts`.
 *
 * Both apps have it, for their notifications. What each does is its product's (`LiveProduct`): Whombat shows live
 * activities and keeps the status widget; Whombat Home keeps the Home widget. A call for the other app's part does
 * nothing (a clear still clears), so shared JavaScript can call it in either app.
 */
class WhombatLiveModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "No React context" }.applicationContext

  override fun definition() = ModuleDefinition {
    Name("WhombatLive")

    Events("onPush", "onPushToken", "onGenericPush", "onPushTap")

    OnCreate {
      current = WeakReference(this@WhombatLiveModule)
      LiveNotifications.ensureChannels(context)
    }

    OnDestroy {
      if (current?.get() === this@WhombatLiveModule) current = null
    }

    Function("isSupported") { true }

    Function("setLocale") { locale: String ->
      LiveLocale.set(context, locale)
    }

    /** The person's boxes by the code their pushes carry, for the box's name before a preview's title. */
    Function("setPushNames") { namesJson: String ->
      PushNames.save(context, namesJson)
    }

    Function("setPushPreviews") { namesJson: String, marksJson: String ->
      PushNames.save(context, namesJson, marksJson)
    }

    /** Which codes are the person's homes', so a home's push without a preview says a home's words. */
    Function("setPushHomes") { codesJson: String ->
      PushNames.saveHomes(context, codesJson)
    }

    /** Tone colors from `@whombat/tokens`, kept for pushes that arrive while the app is closed. */
    Function("configure") { colorsJson: String ->
      LiveColors.save(context, colorsJson)
    }

    /**
     * Start or update an activity. `attributesJson` is iOS's (ActivityKit attributes); resolves with an iOS
     * push token, which Android does not have.
     */
    AsyncFunction("upsert") { displayJson: String, burrow: String, _: String? ->
      LiveNotifications.show(context, LiveDisplay.parse(displayJson, burrow))
      null as String?
    }

    AsyncFunction("end") { key: String, lastJson: String?, burrow: String ->
      LiveNotifications.end(context, key, lastJson?.let { LiveDisplay.parse(it, burrow) })
    }

    AsyncFunction("endAll") {
      LiveNotifications.endAll(context)
    }

    /** Whombat or Whombat Home, as the config plugin built this app. */
    Function("product") { LiveProduct.of(context).id }

    /** Save the latest calm status for the home-screen widget and refresh active widget instances (Whombat only). */
    AsyncFunction("setStatusWidget") { snapshotJson: String ->
      StatusWidgetStore.save(context, snapshotJson)
    }

    /** Clear the home-screen widget back to its signed-out state (optionally only for one box and/or source). */
    AsyncFunction("clearStatusWidget") { applianceId: String?, source: String? ->
      StatusWidgetStore.clear(context, applianceId, source)
    }

    /** Save the Whombat Home widget's snapshot (favourites, All lights off) and redraw it (Whombat Home only). */
    AsyncFunction("setHomeWidget") { snapshotJson: String ->
      HomeWidgetStore.save(context, snapshotJson)
    }

    /** Forget the Whombat Home widget's snapshot; with a box, only when it is that Home box's. */
    AsyncFunction("clearHomeWidget") { box: String? ->
      HomeWidgetStore.clear(context, box)
    }

    /** The Whombat Home widget's saved snapshot, for the app to check a tap's key against (none in Whombat). */
    Function("homeWidget") {
      HomeWidgetStore.raw(context)
    }

    /** Ongoing activities on screen (to end the ones that finished while the app was closed). */
    AsyncFunction("active") {
      LiveNotifications.active(context).map { (key, burrow) -> mapOf("key" to key, "burrow" to burrow) }
    }

    /** Activities shown in the last 24 hours, on screen or not (MN-02): one that timed out isn't brought back unasked. */
    AsyncFunction("recent") {
      LiveNotifications.recent(context)
    }

    /** Inbox and managed notifications in the shade (MN-04): tag, kind, burrow, row, path or ref. */
    AsyncFunction("shade") {
      LiveNotifications.shade(context)
    }

    /** Cancels the shade's notifications with these tags (read in the app, MN-04). */
    AsyncFunction("cancel") { tags: List<String> ->
      LiveNotifications.cancel(context, tags)
    }

    /**
     * A notification FCM itself showed (a managed push while the app was in the background) opens the app with
     * the message's data as the launch intent's extras: its tap as the app's own `<scheme>://push?…`, once.
     */
    Function("launchPushTap") {
      val activity = appContext.currentActivity ?: return@Function null
      consumePushTap(activity.intent, LiveProduct.scheme(context))
    }

    OnNewIntent { intent ->
      consumePushTap(intent, LiveProduct.scheme(context))?.let { url ->
        runCatching { sendEvent("onPushTap", mapOf("url" to url)) }
      }
    }

    /**
     * What Android holds back beyond the app-wide permission (`Delivery`): each Whombat channel and whether it is off,
     * background restriction, battery optimisation and Live Updates.
     */
    Function("deliveryStatus") { Delivery.status(context) }

    /** The settings page for one of those (`channel` with its id, `notifications`, `liveUpdates`, `battery`). */
    Function("openDeliverySettings") { page: String, channel: String? ->
      Delivery.openSettings(context, page, channel) { intent ->
        val activity = appContext.currentActivity
        if (activity != null) activity.startActivity(intent)
        else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    }

    /** Epoch ms of the last managed push this install received (“push delivered”, apart from the session). */
    Function("lastGenericPushAt") {
      val at = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(GENERIC_AT_KEY, 0L)
      if (at > 0L) at.toDouble() else null
    }
  }

  companion object {
    private const val PREFS = "com.whombat.live"
    private const val GENERIC_AT_KEY = "genericPushAt"

    /** FCM's tray notification put `kind` and `ref` in the launch intent: turn them into the tap URL, once. */
    fun consumePushTap(intent: Intent?, scheme: String): String? {
      val extras = intent?.extras ?: return null
      if (!extras.containsKey("google.message_id")) return null
      val kind = extras.getString("kind") ?: return null
      val ref = extras.getString("ref") ?: return null
      // `from` in these extras is Firebase's own sender id; which Whombat sent it is `sentBy`.
      val from = extras.getString("sentBy")
      extras.keySet().toList().forEach { intent.removeExtra(it) }
      return LiveNotifications.pushTapUrl(scheme, kind, ref, from)
    }

    /** A managed push arrived (shown natively): remember when, and tell the app if it runs. */
    fun emitGenericPush(context: Context, kind: String, ref: String, from: String? = null) {
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        .putLong(GENERIC_AT_KEY, System.currentTimeMillis()).apply()
      val module = current?.get() ?: return
      val event = buildMap {
        put("kind", kind)
        put("ref", ref)
        if (from != null) put("from", from)
      }
      runCatching { module.sendEvent("onGenericPush", event) }
    }

    @Volatile private var current: WeakReference<WhombatLiveModule>? = null

    /** A push arrived: the app (if running) refreshes what it shows. */
    fun emitPush(payloadJson: String) {
      val module = current?.get() ?: return
      runCatching { module.sendEvent("onPush", mapOf("payload" to payloadJson)) }
    }

    /** FCM rotated the token: tell the app so it can update its device registration. */
    fun emitPushToken(token: String) {
      val module = current?.get() ?: return
      runCatching { module.sendEvent("onPushToken", mapOf("token" to token)) }
    }
  }
}
