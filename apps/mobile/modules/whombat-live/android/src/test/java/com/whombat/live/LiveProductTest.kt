package com.whombat.live

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** One module, two apps: each does only its own part, in its own scheme and on its own channels. */
class LiveProductTest {
  @Test
  fun onlyHomeIsHomeAndAnythingElseIsWhombat() {
    assertEquals(LiveProduct.HOME, LiveProduct.parse("home"))
    assertEquals(LiveProduct.HOME, LiveProduct.parse(" home "))
    for (value in listOf("whombat", "Home", "", null, "whombat-home")) {
      assertEquals(LiveProduct.WHOMBAT, LiveProduct.parse(value))
    }
  }

  @Test
  fun eachAppOpensItsOwnLinks() {
    assertEquals("whombat", LiveProduct.WHOMBAT.scheme)
    assertEquals("whombat-home", LiveProduct.HOME.scheme)
  }

  @Test
  fun eachAppKeepsItsOwnWidgetAndWork() {
    assertTrue(StatusWidgetStore.hasWidget(LiveProduct.WHOMBAT))
    assertFalse(StatusWidgetStore.hasWidget(LiveProduct.HOME))
    assertTrue(HomeWidgetStore.hasWidget(LiveProduct.HOME))
    assertFalse(HomeWidgetStore.hasWidget(LiveProduct.WHOMBAT))
    // A Whombat's runs, approvals and inbox stay in Whombat.
    assertTrue(WhombatPush.showsPayload(LiveProduct.WHOMBAT))
    assertFalse(WhombatPush.showsPayload(LiveProduct.HOME))
  }

  @Test
  fun eachAppHasItsOwnChannels() {
    assertEquals(
      listOf(LiveNotifications.CHANNEL_NEEDS_YOU, LiveNotifications.CHANNEL_UPDATES, LiveNotifications.CHANNEL_RUNS),
      LiveNotifications.channels(LiveProduct.WHOMBAT),
    )
    assertEquals(
      listOf(
        LiveNotifications.CHANNEL_HOME_ALARM,
        LiveNotifications.CHANNEL_HOME_ALERTS,
        LiveNotifications.CHANNEL_HOME_UPDATES,
      ),
      LiveNotifications.channels(LiveProduct.HOME),
    )
    assertEquals(LiveNotifications.CHANNEL_HOME_ALERTS, LiveNotifications.channelFor(LiveProduct.HOME, needsYou = true))
    assertEquals(LiveNotifications.CHANNEL_HOME_UPDATES, LiveNotifications.channelFor(LiveProduct.HOME, needsYou = false))
    assertEquals(
      LiveNotifications.CHANNEL_HOME_ALARM,
      LiveNotifications.channelFor(LiveProduct.HOME, needsYou = true, alarm = true),
    )
    assertEquals(LiveNotifications.CHANNEL_NEEDS_YOU, LiveNotifications.channelFor(LiveProduct.WHOMBAT, needsYou = true))
    assertEquals(LiveNotifications.CHANNEL_UPDATES, LiveNotifications.channelFor(LiveProduct.WHOMBAT, needsYou = false))
  }

  private fun channel(product: LiveProduct, kind: String, urgent: Boolean) =
    LiveNotifications.channelFor(
      product,
      LiveNotifications.needsYou(product, kind, urgent),
      LiveNotifications.soundsAlarm(product, kind, urgent),
    )

  @Test
  fun `only the alarm's and the detectors' own push sounds as an alarm`() {
    assertEquals(LiveNotifications.CHANNEL_HOME_ALARM, channel(LiveProduct.HOME, "security", urgent = true))
    // Someone who wants to join, or a support visit.
    assertEquals(LiveNotifications.CHANNEL_HOME_ALERTS, channel(LiveProduct.HOME, "security", urgent = false))
    // A routine's urgent message needs the person, but is no alarm; its other ones are the home's ordinary news.
    assertEquals(LiveNotifications.CHANNEL_HOME_ALERTS, channel(LiveProduct.HOME, "run", urgent = true))
    assertEquals(LiveNotifications.CHANNEL_HOME_UPDATES, channel(LiveProduct.HOME, "run", urgent = false))
    // Whombat has no alarm: urgent changes nothing there.
    assertEquals(LiveNotifications.CHANNEL_NEEDS_YOU, channel(LiveProduct.WHOMBAT, "security", urgent = true))
    assertEquals(LiveNotifications.CHANNEL_UPDATES, channel(LiveProduct.WHOMBAT, "run", urgent = true))
  }
}
