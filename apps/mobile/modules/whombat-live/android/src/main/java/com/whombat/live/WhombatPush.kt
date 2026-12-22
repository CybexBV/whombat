package com.whombat.live

import android.content.Context
import android.util.Log
import org.json.JSONObject

/**
 * Handles a Whombat data push (`PushPayload` from `@whombat/core`, sent by the server as the FCM data
 * message's `payload` key) whether or not the app is running:
 *
 * - `liveActivity` present → start / update / end the live activity from its `display`;
 * - otherwise an inbox notification (needs you, mention, agent update) that opens its screen.
 *
 * A managed Whombat's push has no `payload`: control sends the FCM data `kind`, `ref` and, when there is one, the
 * preview (`title`, `body`), the notification's `tag` and `clear` (`ManagedPush`). An explicit `preview: false`
 * takes precedence over the preview text in either format.
 *
 * Whombat Home (`LiveProduct.HOME`) shows only a home's managed pushes: a Whombat's `payload` (its runs, approvals and
 * inbox) is work, which stays in Whombat.
 *
 * The debug build's `DebugPushReceiver` calls the same entry point, so pushes can be tested with adb
 * without Firebase.
 */
object WhombatPush {
  private const val TAG = "WhombatLive"

  /**
   * Returns false when the message is not a push for this app (no `payload` key, no managed `kind`/`ref`, or a Whombat's
   * `payload` reaching Whombat Home).
   */
  fun handle(context: Context, data: Map<String, String>): Boolean {
    val raw = data["payload"]
    if (raw != null && !showsPayload(LiveProduct.of(context))) return false
    if (raw == null) {
      // A managed Whombat's push (control's data-only FCM message, CL-120): kind, ref, its preview and tag.
      val push = ManagedPush.from(data) ?: return false
      if (push.clear) {
        LiveNotifications.clearGeneric(context, push.tag)
      } else {
        LiveNotifications.showGeneric(context, push)
      }
      WhombatLiveModule.emitGenericPush(context, push.kind, push.ref, push.from)
      return true
    }
    return try {
      handlePayload(context, JSONObject(raw), data["preview"])
      true
    } catch (e: Exception) {
      Log.w(TAG, "Ignoring a malformed push: ${e.message}")
      true
    }
  }

  fun handlePayload(context: Context, payload: JSONObject, dataPreview: String? = null) {
    val burrow = payload.optString("burrow")
    val live = payload.optJSONObject("liveActivity")
    if (live != null && !hidesPreview(payload, dataPreview)) {
      val displayJson = live.optJSONObject("display") ?: return
      val display = LiveDisplay.fromJson(displayJson, burrow)
      when (live.optString("event")) {
        "end" -> LiveNotifications.end(context, display.key, display)
        else -> LiveNotifications.show(context, display)
      }
      WhombatLiveModule.emitPush(payload.toString())
      return
    }
    val words by lazy { LiveLocale.localized(context) }
    val (title, body) = inboxText(payload, dataPreview) { words.getString(it) }
    LiveNotifications.showInbox(
      context,
      kind = payload.optString("kind"),
      title = title,
      body = body,
      path = payload.optString("path"),
      burrow = burrow,
      notificationId = if (payload.isNull("notificationId")) null else payload.optString("notificationId"),
    )
    WhombatLiveModule.emitPush(payload.toString())
  }

  /** Whether this app shows a Whombat's own data pushes (live activities and inbox): only Whombat does. */
  internal fun showsPayload(product: LiveProduct): Boolean = product == LiveProduct.WHOMBAT

  internal fun inboxText(payload: JSONObject, dataPreview: String?, getString: (Int) -> String): Pair<String, String> {
    if (!hidesPreview(payload, dataPreview)) return payload.optString("title") to payload.optString("body")
    val kind = when (payload.optString("kind")) {
      "needs_you", "approval_updated" -> "approval"
      "mention" -> "mention"
      "agent_update", "direct", "reply", "message" -> "message"
      "run_progress" -> "run"
      else -> "generic"
    }
    return getString(R.string.whombat_notification_title) to getString(LiveNotifications.GENERIC_TEXT.getValue(kind))
  }

  private fun hidesPreview(payload: JSONObject, dataPreview: String?): Boolean =
    hidesPreview(payload.opt("preview")) || hidesPreview(dataPreview)
}

private fun hidesPreview(value: Any?): Boolean = value == false || value == "false" || value == "0"

/**
 * A managed Whombat's push as control sends it (CT-286, control CL-120; every value a string): `kind` (generic, a
 * `PushKind`), the opaque `ref` a tap resolves, and when present the preview `title` / `body` (plain one-line text,
 * ≤ 80 / ≤ 160 code points), the `tag` (notifications with the same tag replace each other; absent = the ref) and
 * `clear` ("1": remove the notification with that tag, show nothing), and `sentBy`: which Whombat sent it, as this
 * phone's code for it (control's `pushFrom`; absent from an older control). Not `from`, as on iOS: Firebase reserves that
 * key and refuses a message carrying it. `urgent` ("1") is what a home can't let wait: with
 * kind `security` Whombat Home sounds it as an alarm.
 */
data class ManagedPush(
  val kind: String,
  val ref: String,
  val title: String?,
  val body: String?,
  val tag: String,
  val clear: Boolean,
  val from: String? = null,
  val urgent: Boolean = false,
) {
  companion object {
    /** Null when the data is not a managed push (no `kind` or `ref`). */
    fun from(data: Map<String, String>): ManagedPush? {
      val kind = data["kind"] ?: return null
      val ref = data["ref"] ?: return null
      // A broken sender must never become an unmarked notification from an older box.
      val sender = data["sentBy"]
      if (sender != null && !sender.matches(Regex("[A-Za-z0-9_-]{22}"))) return null
      val hidden = hidesPreview(data["preview"])
      return ManagedPush(
        kind = kind,
        ref = ref,
        title = if (hidden) null else data["title"]?.ifBlank { null },
        body = if (hidden) null else data["body"]?.ifBlank { null },
        tag = data["tag"]?.ifEmpty { null } ?: ref,
        clear = data["clear"] == "1" || data["clear"] == "true",
        from = sender,
        urgent = data["urgent"] == "1" || data["urgent"] == "true",
      )
    }
  }
}
