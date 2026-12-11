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
}
