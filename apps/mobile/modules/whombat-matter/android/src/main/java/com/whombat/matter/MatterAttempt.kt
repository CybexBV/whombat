package com.whombat.matter

import android.os.Handler
import android.os.Looper

/** A device open for a second controller, as Play services described it. */
internal class MatterWindow(
  val passcode: Long,
  val address: String,
  val port: Int,
  val vendorId: Int,
  val productId: Int,
)

/**
 * The one device being added from the app right now. The service Play services binds to and the module the app's
 * JavaScript talks to live in the same process and meet here. Everything runs on the main thread, so it needs no locks.
 * A device offered while the app isn't adding one is refused.
 */
internal object MatterAttempt {
  private class Active(val id: String, val onWindow: (MatterWindow) -> Unit) {
    var answer: ((Boolean) -> Unit)? = null
  }

  private val main = Handler(Looper.getMainLooper())
  private var active: Active? = null
  private val late = Runnable { settle(false) }

  /** Runs on the main thread. False while another device is being added. */
  fun begin(id: String, onWindow: (MatterWindow) -> Unit): Boolean {
    if (active != null) return false
    active = Active(id, onWindow)
    return true
  }

  fun isActive(id: String): Boolean = active?.id == id

  /** From the service: hands the device to the app, or refuses it. `answer` is called exactly once. */
  fun offer(window: MatterWindow, answer: (Boolean) -> Unit) {
    main.post {
      val now = active
      if (now == null || now.answer != null) {
        answer(false)
        return@post
      }
      now.answer = answer
      main.postDelayed(late, ANSWER_WITHIN_MS)
      now.onWindow(window)
    }
  }

  /** From the app: whether the Home box has the device. */
  fun answer(id: String, added: Boolean) {
    main.post { if (isActive(id)) settle(added) }
  }

  /** Google's screen closed, or the app stopped: a device still waiting for an answer is refused. */
  fun end(id: String) {
    main.post {
      if (!isActive(id)) return@post
      settle(false)
      active = null
    }
  }

  private fun settle(added: Boolean) {
    main.removeCallbacks(late)
    val answer = active?.answer ?: return
    active?.answer = null
    answer(added)
  }

  /** Longer than the Home box may take to find and add a device (100 s) and the search for it on the network. */
  private const val ANSWER_WITHIN_MS = 170_000L
}
