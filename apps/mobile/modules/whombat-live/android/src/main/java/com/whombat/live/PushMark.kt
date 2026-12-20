package com.whombat.live

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import androidx.core.graphics.PathParser
import org.json.JSONObject

/** The switcher's tile on a private notification, even when the app is closed. */
internal data class PushMark(val icon: String, val letter: String, val ink: String, val fill: String) {
  fun bitmap(): Bitmap? = runCatching {
    val image = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(image)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    paint.color = Color.parseColor(fill)
    canvas.drawRoundRect(0f, 0f, 96f, 96f, 25f, 25f, paint)
    paint.color = Color.parseColor(ink)
    if (icon == "letter") {
      paint.typeface = Typeface.DEFAULT_BOLD
      paint.textSize = 46f
      paint.textAlign = Paint.Align.CENTER
      canvas.drawText(letter, 48f, 48f - (paint.ascent() + paint.descent()) / 2, paint)
    } else {
      paint.style = Paint.Style.STROKE
      paint.strokeJoin = Paint.Join.ROUND
      paint.strokeCap = Paint.Cap.ROUND
      paint.strokeWidth = 2f
      canvas.translate(21.6f, 21.6f)
      canvas.scale(2.2f, 2.2f)
      canvas.drawPath(PathParser.createPathFromPathData(paths.getValue(icon)), paint)
    }
    image
  }.getOrNull()

  companion object {
    private val color = Regex("#[0-9a-fA-F]{6}")

    fun parse(value: JSONObject): PushMark? {
      val icon = value.optString("icon")
      val letter = value.optString("letter")
      val ink = value.optString("ink")
      val fill = value.optString("fill")
      if (!color.matches(ink) || !color.matches(fill)) return null
      if (icon == "letter") {
        // An upper-case initial can expand, for example ß to SS.
        if (letter.isBlank() || letter.length > 3) return null
      } else if (icon !in paths) return null
      return PushMark(icon, letter, ink, fill)
    }

    // Lucide (lucide-react-native, ISC/MIT), as in WhombatMark, 24-unit view box. Only these paths
    // are drawn. A preference or a push cannot supply its own image or path.
    private val paths = mapOf(
      "house" to "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8 M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
      "briefcase" to "M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16 M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z",
      "server" to "M4 2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z M4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z M6 6h.01M6 18h.01",
      "code" to "M18 16l4-4-4-4 M6 8l-4 4 4 4 M14.5 4l-5 16",
      "headset" to "M3 11h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Zm0 0a9 9 0 1 1 18 0m0 0v5a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3Z M21 16v2a4 4 0 0 1-4 4h-5",
      "banknote" to "M4 6h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z M10 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0z M6 12h.01M18 12h.01",
      "star" to "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z",
      "globe" to "M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0z M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20 M2 12h20",
      "music" to "M9 18V5l12-2v13 M3 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0z M15 16a3 3 0 1 0 6 0a3 3 0 1 0-6 0z",
      "camera" to "M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z M9 13a3 3 0 1 0 6 0a3 3 0 1 0-6 0z",
      "zap" to "M15.914 4a1.5 1.5 0 0 0-2.474-1.561l-9 9A1.5 1.5 0 0 0 5.5 14h4.002a.5.5 0 0 1 .471.666L8.086 20a1.5 1.5 0 0 0 2.475 1.56l9-9A1.5 1.5 0 0 0 18.5 10h-3.997a.5.5 0 0 1-.472-.667z",
    )
  }
}
