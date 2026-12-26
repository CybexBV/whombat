package com.whombat.matter

import android.app.Service
import android.content.Intent
import android.os.IBinder
import com.google.android.gms.home.matter.commissioning.CommissioningCompleteMetadata
import com.google.android.gms.home.matter.commissioning.CommissioningRequestMetadata
import com.google.android.gms.home.matter.commissioning.CommissioningService

/**
 * What Play services calls once it has put a new Matter device on the home network: it opened the device for a second
 * controller and says with which one-time passcode and at which address. The Home box is that controller, so this only
 * passes them to the app (`MatterAttempt`) and tells Play services how it ended. Nothing here is logged or kept.
 */
class WhombatMatterService : Service(), CommissioningService.Callback {
  private lateinit var google: CommissioningService

  override fun onCreate() {
    super.onCreate()
    google = CommissioningService.Builder(this).setCallback(this).build()
  }

  override fun onBind(intent: Intent?): IBinder = google.asBinder()

  override fun onCommissioningRequested(metadata: CommissioningRequestMetadata) {
    val window = MatterWindow(
      passcode = metadata.passcode,
      address = metadata.networkLocation.ipAddress.hostAddress ?: "",
      port = metadata.networkLocation.port,
      vendorId = metadata.deviceDescriptor.vendorId,
      productId = metadata.deviceDescriptor.productId,
    )
    MatterAttempt.offer(window) { added ->
      if (added) {
        google.sendCommissioningComplete(CommissioningCompleteMetadata.builder().build())
      } else {
        google.sendCommissioningError(CommissioningService.CommissioningError.OTHER)
      }
    }
  }
}
