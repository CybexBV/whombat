package com.whombat.matter

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.moduleinstall.InstallStatusListener
import com.google.android.gms.common.moduleinstall.ModuleInstall
import com.google.android.gms.common.moduleinstall.ModuleInstallRequest
import com.google.android.gms.common.moduleinstall.ModuleInstallStatusUpdate.InstallState
import com.google.android.gms.home.matter.Matter
import com.google.android.gms.home.matter.commissioning.CommissioningClient
import com.google.android.gms.home.matter.commissioning.CommissioningRequest
import com.google.android.gms.home.matter.commissioning.CommissioningResult
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * `WhombatMatter` (Android): Google Play services sets a new Matter device up over Bluetooth, on the home's Wi-Fi or
 * Thread, with its own screens (it also scans the QR code), and hands it to the Home box through
 * `WhombatMatterService`. `modules/whombat-matter/index.ts` says what the app does with it.
 *
 * - `status()`: `ready`, `update` (Play services is too old) or `unavailable`.
 * - `start(attempt, home)`: opens Google's screen and resolves when it closes: `{done, status, name}`. `status` is
 *   Google's own number for why it stopped, `name` what the person called the device there.
 * - event `onWindow`: the device is open for the Home box. It holds a one-time passcode: never log it.
 * - `answer(attempt, added)`: whether the Home box has it, which Google's screen then shows.
 * - `cancel(attempt)`: closes Google's screen.
 */
class WhombatMatterModule : Module() {
  private class Running(val attempt: String, val promise: Promise) {
    var opened = false
  }

  private val main = Handler(Looper.getMainLooper())
  private var running: Running? = null

  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "No React context" }

  override fun definition() = ModuleDefinition {
    Name("WhombatMatter")

    Events("onWindow")

    AsyncFunction("status") { status() }

    AsyncFunction("start") { attempt: String, _: String, promise: Promise ->
      main.post { begin(attempt, promise) }
    }

    AsyncFunction("answer") { attempt: String, added: Boolean ->
      MatterAttempt.answer(attempt, added)
    }

    AsyncFunction("cancel") { attempt: String ->
      main.post { cancel(attempt) }
      Unit
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode == REQUEST) main.post { closed(payload.resultCode, payload.data) }
    }

    OnDestroy {
      main.post { running?.let { finish(it, done = false, status = CANCELED, name = null) } }
    }
  }

  private fun status(): String {
    // Google's commissioning needs Android 8.1.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) return "unavailable"
    return when (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context)) {
      ConnectionResult.SUCCESS -> "ready"
      ConnectionResult.SERVICE_VERSION_UPDATE_REQUIRED, ConnectionResult.SERVICE_UPDATING -> "update"
      else -> "unavailable"
    }
  }

  private fun begin(attempt: String, promise: Promise) {
    val activity = appContext.currentActivity
    if (activity == null || status() != "ready") {
      return promise.reject("unavailable", "This phone can't set up Matter devices now.", null)
    }
    val started = MatterAttempt.begin(attempt) { window ->
      sendEvent(
        "onWindow",
        mapOf(
          "attempt" to attempt,
          "passcode" to window.passcode.toDouble(),
          "address" to window.address,
          "port" to window.port,
          "vendorId" to window.vendorId,
          "productId" to window.productId,
        ),
      )
    }
    if (!started) return promise.reject("busy", "Another device is being added.", null)
    val run = Running(attempt, promise)
    running = run
    keepTimersRunning()

    val client = Matter.getCommissioningClient(activity)
    // Google's own “new device nearby” card would come up over this screen.
    client.suppressHalfSheetNotification()
    withHomePart(client, run) { open(client, run) }
  }

  /** Play services fetches its Home part when it is first needed; it takes seconds, and only once per phone. */
  private fun withHomePart(client: CommissioningClient, run: Running, next: () -> Unit) {
    val installer = ModuleInstall.getClient(context)
    var settled = false
    lateinit var listener: InstallStatusListener
    fun settle(ok: Boolean) {
      if (settled) return
      settled = true
      installer.unregisterListener(listener)
      if (running !== run) return
      if (ok) next() else finish(run, done = false, status = NO_HOME_PART, name = null)
    }
    listener = InstallStatusListener { update ->
      when (update.installState) {
        InstallState.STATE_COMPLETED -> main.post { settle(true) }
        InstallState.STATE_FAILED, InstallState.STATE_CANCELED -> main.post { settle(false) }
        else -> Unit
      }
    }
    installer.installModules(ModuleInstallRequest.newBuilder().addApi(client).setListener(listener).build())
      .addOnSuccessListener { if (it.areModulesAlreadyInstalled()) settle(true) }
      .addOnFailureListener { settle(false) }
    main.postDelayed({ settle(false) }, HOME_PART_WITHIN_MS)
  }

  private fun open(client: CommissioningClient, run: Running) {
    val request = CommissioningRequest.builder()
      .setCommissioningService(ComponentName(context, WhombatMatterService::class.java))
      .build()
    client.commissionDevice(request)
      .addOnSuccessListener { sender -> launch(sender, run) }
      .addOnFailureListener { finish(run, done = false, status = statusOf(it), name = null) }
  }

  private fun launch(sender: IntentSender, run: Running) {
    if (running !== run) return
    val activity = appContext.currentActivity
    try {
      requireNotNull(activity).startIntentSenderForResult(sender, REQUEST, null, 0, 0, 0)
      run.opened = true
    } catch (e: Exception) {
      finish(run, done = false, status = null, name = null)
    }
  }

  private fun closed(resultCode: Int, data: Intent?) {
    val run = running ?: return
    var status: Int? = null
    var name: String? = null
    try {
      name = CommissioningResult.fromIntentSenderResult(resultCode, data).deviceName
    } catch (e: Exception) {
      status = statusOf(e)
    }
    val done = resultCode == Activity.RESULT_OK
    // Closed with no reason given: the person went back.
    if (!done && status == null && resultCode == Activity.RESULT_CANCELED) status = CANCELED
    finish(run, done, status, name)
  }

  private fun cancel(attempt: String) {
    val run = running?.takeIf { it.attempt == attempt } ?: return
    if (run.opened) appContext.currentActivity?.finishActivity(REQUEST)
    finish(run, done = false, status = CANCELED, name = null)
  }

  private fun finish(run: Running, done: Boolean, status: Int?, name: String?) {
    if (running !== run) return
    running = null
    MatterAttempt.end(run.attempt)
    run.promise.resolve(mapOf("done" to done, "status" to status, "name" to name))
  }

  private fun statusOf(error: Exception): Int? = (error as? ApiException)?.statusCode

  /**
   * React Native stops an app's timers while another app's screen is in front, and Google's is. A headless task keeps
   * them, so the search and the call to the Home box have their limits meanwhile. `index.ts` registers the task and
   * ends it.
   */
  private fun keepTimersRunning() {
    val react = appContext.reactContext as? ReactContext ?: return
    if (!react.hasActiveReactInstance()) return
    val task = HeadlessJsTaskConfig(AWAKE_TASK, Arguments.createMap(), AWAKE_FOR_MS, true)
    runCatching { HeadlessJsTaskContext.getInstance(react).startTask(task) }
  }

  private companion object {
    const val REQUEST = 0x3a77
    const val AWAKE_TASK = "WhombatMatterAwake"
    const val AWAKE_FOR_MS = 15 * 60_000L
    const val HOME_PART_WITHIN_MS = 60_000L
    /** Google's `CommonStatusCodes.CANCELED`. */
    const val CANCELED = 16
    /** `CommonStatusCodes.API_NOT_CONNECTED`: the Home part of Play services didn't come. */
    const val NO_HOME_PART = 17
  }
}
