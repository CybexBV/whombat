package com.whombat.live

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WhombatPushTest {
  @Test
  fun hiddenPreviewUsesEnglishCopy() {
    assertHiddenPreview("You were mentioned")
  }

  @Test
  fun hiddenPreviewUsesDutchCopy() {
    assertHiddenPreview("Je bent genoemd")
  }

  @Test
  fun managedPushDropsPrivateTextForBothFcmFlags() {
    val data = mapOf("kind" to "mention", "ref" to "opaque", "title" to "Private title", "body" to "Private body")
    for (flag in listOf("false", "0")) {
      val push = requireNotNull(ManagedPush.from(data + ("preview" to flag)))
      assertNull(push.title)
      assertNull(push.body)
      assertEquals("opaque", push.ref)
    }
    val allowed = requireNotNull(ManagedPush.from(data + ("preview" to "true")))
    assertEquals("Private title", allowed.title)
    assertEquals("Private body", allowed.body)
  }

  @Test
  fun managedPushKeepsWhichWhombatSentIt() {
    val data = mapOf("kind" to "message", "ref" to "opaque")
    assertEquals("gzrQKpY9BK36_PB_nhZoqV", ManagedPush.from(data + ("sentBy" to "gzrQKpY9BK36_PB_nhZoqV"))?.from)
    assertNull(ManagedPush.from(data)?.from)
    assertNull(ManagedPush.from(data + ("sentBy" to ""))?.from)
    // Firebase's own `from` (its sender id) is not a Whombat.
    assertNull(ManagedPush.from(data + ("from" to "781375708496"))?.from)
  }

  @Test
  fun managedPushSaysWhenItIsUrgent() {
    val data = mapOf("kind" to "security", "ref" to "opaque")
    assertEquals(true, ManagedPush.from(data + ("urgent" to "1"))?.urgent)
    assertEquals(true, ManagedPush.from(data + ("urgent" to "true"))?.urgent)
    // An older control sends none: shown as before.
    assertEquals(false, ManagedPush.from(data)?.urgent)
    assertEquals(false, ManagedPush.from(data + ("urgent" to "0"))?.urgent)
  }

  @Test
  fun urgentPushGoesOnTheAlarmChannel() {
    assertEquals(LiveNotifications.CHANNEL_ALARM, Look.of(needsYou = true, urgent = true).channel)
    assertEquals(LiveNotifications.CHANNEL_ALARM, Look.of(needsYou = false, urgent = true).channel)
    assertEquals(LiveNotifications.CHANNEL_NEEDS_YOU, Look.of(needsYou = true, urgent = false).channel)
    assertEquals(LiveNotifications.CHANNEL_UPDATES, Look.of(needsYou = false, urgent = false).channel)
  }

  private fun assertHiddenPreview(genericBody: String) {
    val payload = JSONObject().put("kind", "mention").put("title", "Private title").put("body", "Private body")
    val strings = mapOf(R.string.whombat_notification_title to "Whombat", R.string.whombat_push_mention to genericBody)
    for (flag in listOf(false, "false", "0")) {
      payload.put("preview", flag)
      assertEquals("Whombat" to genericBody, WhombatPush.inboxText(payload, null, strings::getValue))
    }
    payload.put("preview", true)
    assertEquals("Whombat" to genericBody, WhombatPush.inboxText(payload, "false", strings::getValue))
    assertEquals("Private title" to "Private body", WhombatPush.inboxText(payload, null, strings::getValue))
  }
}
