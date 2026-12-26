package com.whombat.lan

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.annotation.RequiresApi
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.Inet4Address
import java.net.InetAddress
import java.util.concurrent.Executor

/**
 * `WhombatLan` (Android): finds services of one DNS-SD type on the Wi-Fi, so a person with no Whombat yet can add the
 * Whombat Home box next to them (`modules/whombat-lan/index.ts` reads what the box says about itself).
 *
 * `browse(type, timeoutMs)` resolves with `[{name, host, addresses, port, txt}]` (IPv4 addresses only: the box is
 * reached by its address on the home network) or rejects with `unavailable` (no Wi-Fi or no discovery service) or
 * `failed`. Android doesn't ask the person for this, so `denied` never comes from here.
 *
 * `browseAll(type, timeoutMs)` is the same with every address, IPv6 too: a Matter device on Thread has no other.
 */
class WhombatLanModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "No React context" }.applicationContext

  override fun definition() = ModuleDefinition {
    Name("WhombatLan")

    AsyncFunction("browse") { serviceType: String, timeoutMs: Int, promise: Promise ->
      LanBrowse(context, serviceType, timeoutMs, promise).start()
    }

    AsyncFunction("browseAll") { serviceType: String, timeoutMs: Int, promise: Promise ->
      LanBrowse(context, serviceType, timeoutMs, promise, ipv4Only = false).start()
    }
  }
}

/**
 * One browse. Android calls the discovery and resolve listeners on threads of its own; every step here is posted to
 * the main looper, so the browse's state is only ever touched from one thread and needs no locks.
 */
internal class LanBrowse(
  context: Context,
  private val type: String,
  timeoutMs: Int,
  private val promise: Promise,
  private val ipv4Only: Boolean = true,
) {
  private val main = Handler(Looper.getMainLooper())
  private val onMain = Executor { main.post(it) }
  private val nsd: NsdManager? = context.getSystemService(NsdManager::class.java)
  private val wifi: WifiManager? = context.getSystemService(WifiManager::class.java)
  private val connectivity: ConnectivityManager? = context.getSystemService(ConnectivityManager::class.java)
  private val timeout = timeoutMs.coerceIn(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS).toLong()

  private var lock: WifiManager.MulticastLock? = null
  private var discovering = false
  private var done = false
  private val seen = HashSet<String>()

  /** Below Android 14 a resolve fails while another one runs, so found services wait their turn here. */
  private val waiting = ArrayDeque<NsdServiceInfo>()
  private var resolving = false

  /** Android 14+: the callbacks that keep a service resolved, unregistered when the browse ends. */
  private val callbacks = ArrayList<Any>()

  /** The services with an address, by name, in the order they were found. */
  private val results = LinkedHashMap<String, Map<String, Any?>>()

  fun start() {
    main.post { begin() }
  }

  private fun begin() {
    val nsd = nsd ?: return fail("unavailable", "This phone has no network service discovery.")
    val wifi = wifi ?: return fail("unavailable", "The phone isn't on a Wi-Fi network.")
    if (!onLocalNetwork()) return fail("unavailable", "The phone isn't on a Wi-Fi network.")
    // Many phones drop multicast while the screen's app doesn't hold this lock, and mDNS answers are multicast.
    lock = runCatching {
      wifi.createMulticastLock(LOCK_TAG).apply {
        setReferenceCounted(false)
        acquire()
      }
    }.getOrNull()
    try {
      nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, discovery)
      discovering = true
    } catch (e: Exception) {
      return fail("failed", "Discovery didn't start: ${e.message}")
    }
    main.postDelayed({ finish() }, timeout)
  }

  /** Whether any network the phone has is a Wi-Fi or a wired one: a box on the home network is on one of those. */
  private fun onLocalNetwork(): Boolean {
    val connectivity = connectivity ?: return true
    // Every network, not only the active one: a VPN in front of the Wi-Fi is the active network then.
    @Suppress("DEPRECATION")
    val networks = connectivity.allNetworks
    return networks.any { network ->
      val caps = connectivity.getNetworkCapabilities(network) ?: return@any false
      caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
    }
  }

  private val discovery = object : NsdManager.DiscoveryListener {
    override fun onDiscoveryStarted(serviceType: String) {}

    override fun onDiscoveryStopped(serviceType: String) {}

    override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
      main.post {
        // Android unregistered the listener itself: stopping it again would throw.
        discovering = false
        fail("failed", "Discovery didn't start (error $errorCode).")
      }
    }

    override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}

    override fun onServiceFound(info: NsdServiceInfo) {
      main.post { found(info) }
    }

    // A box that leaves within the few seconds of a browse is rare; one that left is simply not answered later.
    override fun onServiceLost(info: NsdServiceInfo) {}
  }

  private fun found(info: NsdServiceInfo) {
    if (done || !seen.add(info.serviceName)) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      watch(info)
    } else {
      waiting.addLast(info)
      resolveNext()
    }
  }

  /** Android 14+: resolves the service and hears its address and TXT record, several services at once. */
  @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private fun watch(info: NsdServiceInfo) {
    val nsd = nsd ?: return
    val callback = object : NsdManager.ServiceInfoCallback {
      override fun onServiceInfoCallbackRegistrationFailed(errorCode: Int) {}

      override fun onServiceUpdated(serviceInfo: NsdServiceInfo) {
        if (!done) record(serviceInfo, serviceInfo.hostAddresses)
      }

      override fun onServiceLost() {}

      override fun onServiceInfoCallbackUnregistered() {}
    }
    try {
      nsd.registerServiceInfoCallback(info, onMain, callback)
      callbacks.add(callback)
    } catch (e: IllegalArgumentException) {
      // This service can't be resolved; the others still can.
    }
  }

  /** Below Android 14: resolves the next waiting service, one at a time. */
  @Suppress("DEPRECATION")
  private fun resolveNext() {
    val nsd = nsd ?: return
    if (done || resolving) return
    val next = waiting.removeFirstOrNull() ?: return
    resolving = true
    val listener = object : NsdManager.ResolveListener {
      override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
        main.post {
          resolving = false
          resolveNext()
        }
      }

      override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
        main.post {
          resolving = false
          if (!done) record(serviceInfo, listOfNotNull(serviceInfo.host))
          resolveNext()
        }
      }
    }
    try {
      nsd.resolveService(next, listener)
    } catch (e: IllegalArgumentException) {
      resolving = false
      main.post { resolveNext() }
    }
  }

  private fun record(info: NsdServiceInfo, addresses: List<InetAddress>) {
    val usable = addresses.filter { !ipv4Only || it is Inet4Address }.mapNotNull { it.hostAddress }
    if (usable.isEmpty()) return
    val txt = HashMap<String, String>()
    info.attributes?.forEach { (key, value) -> txt[key] = value?.toString(Charsets.UTF_8) ?: "" }
    results[info.serviceName] = mapOf(
      "name" to info.serviceName,
      // The box's host name needs Android 15's API; the address is what the app uses.
      "host" to null,
      "addresses" to usable,
      "port" to info.port,
      "txt" to txt,
    )
  }

  private fun finish() {
    if (done) return
    done = true
    stop()
    promise.resolve(results.values.toList())
  }

  private fun fail(code: String, message: String) {
    if (done) return
    done = true
    stop()
    promise.reject(code, message, null)
  }

  private fun stop() {
    main.removeCallbacksAndMessages(null)
    val nsd = nsd
    if (discovering && nsd != null) runCatching { nsd.stopServiceDiscovery(discovery) }
    discovering = false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) unwatchAll()
    waiting.clear()
    runCatching { lock?.takeIf { it.isHeld }?.release() }
    lock = null
  }

  @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  private fun unwatchAll() {
    val nsd = nsd ?: return
    for (callback in callbacks) {
      runCatching { nsd.unregisterServiceInfoCallback(callback as NsdManager.ServiceInfoCallback) }
    }
    callbacks.clear()
  }

  private companion object {
    const val LOCK_TAG = "whombat-lan"
    const val MIN_TIMEOUT_MS = 500
    const val MAX_TIMEOUT_MS = 30_000
  }
}
