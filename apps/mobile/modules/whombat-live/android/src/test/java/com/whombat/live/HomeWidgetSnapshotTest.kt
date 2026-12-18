package com.whombat.live

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class HomeWidgetSnapshotTest {
  private val key = "k".repeat(43)

  /** The widget is Whombat Home's, so it reads snapshots in the Home app's own scheme. */
  private fun parse(json: String) = HomeWidgetSnapshot.parse(json, LiveProduct.HOME.scheme)

  private fun tile(name: String, url: String, place: String? = null) =
    """{"id":"x","name":"$name","place":${place?.let { "\"$it\"" } ?: "null"},"state":"On","on":true,""" +
      """"hint":"Switches it off","url":"$url","act":null}"""

  private fun snapshot(
    tiles: List<String>,
    lightsUrl: String = "whombat-home://homebox/box_a?widget=lights&key=$key",
    expiresAt: Long? = null,
    updatedAt: Long = 1L,
  ) =
    """{"v":1,"box":"box_a","boxName":"Home","key":"$key","updatedAt":$updatedAt,"locale":"en-GB",""" +
      (expiresAt?.let { """"expiresAt":$it,""" } ?: "") +
      """"open":"whombat-home://homebox/box_a","empty":"No favourites yet.","tiles":[${tiles.joinToString(",")}],""" +
      """"lightsOff":${tile("All lights off", lightsUrl)}}"""

  @Test
  fun readsWhatTheAppWrote() {
    val parsed = requireNotNull(
      parse(
        snapshot(listOf(tile("Kitchen lamp", "whombat-home://homebox/box_a?widget=v%3Adev.on&key=$key", "Kitchen"))),
      ),
    )
    assertEquals("Home", parsed.boxName)
    assertEquals(1, parsed.tiles.size)
    assertEquals("Kitchen", parsed.tiles[0].place)
    assertEquals(true, parsed.tiles[0].on)
    assertEquals("All lights off", parsed.lightsOff.name)
  }

  @Test
  fun keepsNoPlaceForNull() {
    val parsed = requireNotNull(parse(snapshot(listOf(tile("Gate", "whombat-home://homebox/box_a")))))
    assertNull(parsed.tiles[0].place)
  }

  @Test
  fun dropsTilesThatOpenAnythingButTheApp() {
    val parsed = requireNotNull(
      parse(snapshot(listOf(tile("Gate", "https://example.com/x"), tile("Lamp", "whombat-home://homebox/box_a")))),
    )
    assertEquals(listOf("Lamp"), parsed.tiles.map { it.name })
    assertNull(parse(snapshot(emptyList(), lightsUrl = "https://example.com/off")))
  }

  @Test
  fun opensNoOtherAppsLinks() {
    // A tile or page in Whombat's own scheme would open Whombat, not Home: nothing in the snapshot may.
    val whombat = "whombat://homebox/box_a?widget=lights&key=$key"
    val tiles = listOf(tile("Gate", whombat), tile("Lamp", "whombat-home://homebox/box_a"))
    val parsed = requireNotNull(parse(snapshot(tiles)))
    assertEquals(listOf("Lamp"), parsed.tiles.map { it.name })
    assertNull(parse(snapshot(emptyList(), lightsUrl = whombat)))
    assertNull(parse(snapshot(emptyList()).replace("\"open\":\"whombat-home://", "\"open\":\"whombat://")))
    assertNull(HomeWidgetSnapshot.parse(snapshot(emptyList()), LiveProduct.WHOMBAT.scheme))
  }

  @Test
  fun keepsAtMostEight() {
    val tiles = (1..12).map { tile("T$it", "whombat-home://homebox/box_a") }
    assertEquals(8, requireNotNull(parse(snapshot(tiles))).tiles.size)
  }

  @Test
  fun showsNoTilesOnceTheSharedViewRanOut() {
    val lamp = tile("Light 1", "whombat-home://homebox/box_a")
    val shared = requireNotNull(parse(snapshot(listOf(lamp), expiresAt = 1_000L, updatedAt = 500L)))
    assertEquals(listOf("Light 1"), shared.tilesAt(500L).map { it.name })
    assertEquals(listOf("Light 1"), shared.tilesAt(999L).map { it.name })
    assertEquals(emptyList<HomeWidgetTile>(), shared.tilesAt(1_000L))
    // Clock jumped backward before the snapshot was written: fail closed.
    assertEquals(emptyList<HomeWidgetTile>(), shared.tilesAt(499L))
    assertEquals("No favourites yet.", shared.empty)
    // Favourites carry no expiry and stay as they were saved.
    val favourites = requireNotNull(parse(snapshot(listOf(lamp), updatedAt = 500L)))
    assertNull(favourites.expiresAt)
    assertEquals(1, favourites.tilesAt(Long.MAX_VALUE).size)
    assertEquals(1, favourites.tilesAt(100L).size)
  }

  @Test
  fun refusesAnotherVersionOrGarbage() {
    assertNull(parse(snapshot(emptyList()).replace("\"v\":1", "\"v\":2")))
    assertNull(parse("{"))
    assertNotNull(parse(snapshot(emptyList())))
  }
}
