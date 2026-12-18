package com.whombat.updater

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

class UpdatePolicyTest {
  private val home = "com.whombat.home"
  private val work = "com.whombat.mobile"

  @get:Rule val folder = TemporaryFolder()

  @Test fun backgroundChecksAcceptOnlyThisProductAndLegacyWhombat() {
    val old = """{"android":{"version":"1.0.2","versionCode":1000002}}"""
    val expected = PublishedUpdate("1.0.2", 1000002)
    fun withApp(app: String) = old.replace("\"version\"", """"app":$app,"version"""")
    val household = withApp("\"home\"")
    val whombat = withApp("\"whombat\"")
    assertEquals(expected, publishedUpdate(old, work))
    assertEquals(expected, publishedUpdate(whombat, work))
    assertEquals(expected, publishedUpdate(household, home))
    assertNull(publishedUpdate(old, home))
    assertNull(publishedUpdate(whombat, home))
    assertNull(publishedUpdate(household, work))
    assertNull(publishedUpdate(household, "other"))
    assertNull(publishedUpdate(withApp("null"), work))
    assertNull(publishedUpdate(withApp("\"unknown\""), home))
    assertNull(publishedUpdate(household.replace("1000002", "1000003"), home))
    assertNull(publishedUpdate(household.replace("1000002", "1000002.1"), home))
  }

  @Test fun backgroundNotificationNamesItsOwnApp() {
    assertEquals("whombat_home_small", updateIcon(home))
    assertEquals("whombat_live_small", updateIcon(work))
    val homeWords = updateWords(home)
    assertEquals(R.string.whombat_updater_home_title, homeWords.title)
    assertEquals(R.string.whombat_updater_home_description, homeWords.description)
    val whombatWords = updateWords(work)
    assertEquals(R.string.whombat_updater_title, whombatWords.title)
    assertEquals(R.string.whombat_updater_description, whombatWords.description)
    assertEquals(whombatWords.channel, homeWords.channel)
    assertEquals(whombatWords.body, homeWords.body)

    for (dir in listOf("values", "values-nl")) {
      val strings = strings(dir)
      assertEquals(dir, wordKeys, strings.keys)
      for (key in listOf("whombat_updater_home_title", "whombat_updater_home_description")) {
        assertTrue("$dir $key", strings.getValue(key).contains("Whombat Home"))
      }
      for (key in listOf("whombat_updater_title", "whombat_updater_description")) {
        assertTrue("$dir $key", strings.getValue(key).contains("Whombat"))
        assertFalse("$dir $key", strings.getValue(key).contains("Home"))
      }
    }
  }

  private val wordKeys = setOf(
    "whombat_updater_channel",
    "whombat_updater_description",
    "whombat_updater_title",
    "whombat_updater_body",
    "whombat_updater_home_description",
    "whombat_updater_home_title",
  )

  /** Gradle runs unit tests in the module's folder, so the shipped resources are read as they are. */
  private fun strings(folder: String): Map<String, String> {
    val file = File("src/main/res/$folder/strings.xml")
    val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file).getElementsByTagName("string")
    return (0 until nodes.length).associate { i ->
      val node = nodes.item(i) as Element
      node.getAttribute("name") to node.textContent
    }
  }

  @Test fun packageAndAnnouncedBuildMustMatchAndAdvance() {
    assertTrue(matchesBuild(home, 1000000, home, 1000001, 1000001))
    assertFalse(matchesBuild(home, 1000000, work, 5000000, 5000000))
    assertFalse(matchesBuild(work, 1000000, home, 1000001, 1000001))
    assertFalse(matchesBuild(home, 1000000, home, 1000002, 1000001))
    assertFalse(matchesBuild(home, 1000000, home, 1000000, 1000000))
    assertFalse(matchesBuild(home, 1000000, home, 999999, 999999))
  }

  @Test fun signerMustMatchOrRotateForward() {
    val ours = setOf("current")
    assertTrue(signedLikeUs(ours, ours, emptySet()))
    assertTrue(signedLikeUs(ours, setOf("new"), setOf("current", "new")))
    assertFalse(signedLikeUs(ours, setOf("other"), emptySet()))
    assertFalse(signedLikeUs(ours, setOf("old"), setOf("old")))
    assertFalse(signedLikeUs(ours, setOf("current", "other"), ours))
    assertFalse(signedLikeUs(emptySet<String>(), emptySet(), emptySet()))
  }

  @Test fun installerRefusesReplacedOrChangedFiles() {
    val file = folder.newFile("staged.apk").apply { writeText("abc") }
    val verified = VerifiedUpdate(file, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    assertTrue(verified.matches(file))
    assertFalse(verified.matches(folder.newFile("other.apk").apply { writeText("abc") }))
    file.writeText("xyz")
    assertFalse(verified.matches(file))
    file.delete()
    assertFalse(verified.matches(file))
  }
}
