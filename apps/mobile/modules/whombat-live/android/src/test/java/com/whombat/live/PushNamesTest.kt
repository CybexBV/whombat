package com.whombat.live

import org.junit.Assert.assertEquals
import org.junit.Test

class PushNamesTest {
  private val names = mapOf("code-home" to "Linden Lane", "code-office" to "Burrow HQ")

  @Test
  fun previewStartsWithItsBoxName() {
    assertEquals("Linden Lane · Front door opened", PushNames.titled(names, "code-home", "Front door opened"))
  }

  @Test
  fun unknownOrMissingCodeKeepsTheTitle() {
    assertEquals("Mara replied", PushNames.titled(names, "code-other", "Mara replied"))
    assertEquals("Mara replied", PushNames.titled(names, null, "Mara replied"))
    assertEquals("Mara replied", PushNames.titled(emptyMap(), "code-home", "Mara replied"))
  }

  @Test
  fun nameIsNotAddedTwice() {
    assertEquals("Burrow HQ · Mara replied", PushNames.titled(names, "code-office", "Burrow HQ · Mara replied"))
  }

  @Test
  fun aHomesPushWithoutAPreviewIsAHomes() {
    val homes = setOf("code-home")
    assertEquals(true, PushNames.fromHome(homes, "code-home", preview = false))
    assertEquals(false, PushNames.fromHome(homes, "code-home", preview = true))
    assertEquals(false, PushNames.fromHome(homes, "code-office", preview = false))
    assertEquals(false, PushNames.fromHome(homes, null, preview = false))
  }

  @Test
  fun aHomesMarkDoesNotNeedASavedSenderInTheHomeApp() {
    assertEquals(true, PushNames.homeIcon(true, emptySet(), null))
    assertEquals(true, PushNames.homeIcon(true, emptySet(), "new-home"))
    assertEquals(true, PushNames.homeIcon(false, setOf("home"), "home"))
    assertEquals(false, PushNames.homeIcon(false, setOf("home"), "office"))
    assertEquals(false, PushNames.homeIcon(false, emptySet(), null))
  }

  @Test
  fun everyPushInWhombatHomeReadsAsAHomes() {
    val homes = setOf("code-home")
    // Whombat Home: with or without a preview, from a known code or not.
    for (preview in listOf(true, false)) {
      for (from in listOf("code-home", "code-office", null)) {
        assertEquals(true, PushNames.readsAsHome(homeApp = true, homes, from, preview))
      }
    }
    // Whombat: only a home's push without a preview.
    assertEquals(true, PushNames.readsAsHome(homeApp = false, homes, "code-home", preview = false))
    assertEquals(false, PushNames.readsAsHome(homeApp = false, homes, "code-home", preview = true))
    assertEquals(false, PushNames.readsAsHome(homeApp = false, homes, "code-office", preview = false))
  }

  @Test
  fun aHomesTitleIsItsNameOrTheProducts() {
    assertEquals("Linden Lane", PushNames.homeTitle(names, "code-home", "Whombat Home"))
    assertEquals("Whombat Home", PushNames.homeTitle(emptyMap(), "code-home", "Whombat Home"))
    assertEquals("Whombat Home", PushNames.homeTitle(names, null, "Whombat Home"))
  }
}
