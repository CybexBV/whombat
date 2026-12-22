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
      LiveNotifications.channelFor(LiveProduct.HOME, needsYou = false, urgent = true),
    )
    // Whombat has no alarm: an urgent message there stays an ordinary one.
    assertEquals(
      LiveNotifications.CHANNEL_UPDATES,
      LiveNotifications.channelFor(LiveProduct.WHOMBAT, needsYou = false, urgent = true),
    )
    assertEquals(LiveNotifications.CHANNEL_NEEDS_YOU, LiveNotifications.channelFor(LiveProduct.WHOMBAT, needsYou = true))
    assertEquals(LiveNotifications.CHANNEL_UPDATES, LiveNotifications.channelFor(LiveProduct.WHOMBAT, needsYou = false))
  }
}
