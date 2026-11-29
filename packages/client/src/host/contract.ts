/**
 * The hardware report's, the network's and Bluetooth's wire shapes (Whombat hardware-support.md HD-03, HD-05, HD-06;
 * contracts 0.102.0, CT-560…CT-569; Whombat bluetooth.md, contracts 0.109.0), as this client uses them:
 * `@whombat/protocol/session`'s `HostHardware`, `HostNetwork`, `WifiScan`, `NetworkChange`, `BluetoothState`, the
 * `host.hardware`, `host.network`, `host.wifi.*` and `host.bluetooth*` ops' inputs and answers and the refusals, in one
 * place for the network, hardware and Bluetooth models (as `desk/contract.ts` is for the desk). Contracts 3.13 (Whombat
 * network-move.md): Wi-Fi only and the cable again (`host.cable.set`, `CableChange`), the servers' move (`ServerMove`),
 * the cards' hardware addresses and `sameSubnet`.
 */
/* Bluetooth (contracts 0.109.0, CT-670…CT-677; Whombat bluetooth.md BT-01…BT-10): the state, a scan, a pairing, the
 * `host.bluetooth*` ops' inputs and answers, the refusals (`details.code`) and the timings. */
export {
  BLUETOOTH_ERROR_STATUS,
  BLUETOOTH_ERRORS,
  BLUETOOTH_KINDS,
  BLUETOOTH_PAIRING_S,
  BLUETOOTH_POLL_MS,
  BLUETOOTH_RESULT_KEEP_S,
  BLUETOOTH_SCAN_S,
  BluetoothDevice,
  BluetoothErrorCode,
  BluetoothKind,
  BluetoothMissing,
  BluetoothPairing,
  BluetoothPairingFailure,
  BluetoothPairingPhase,
  BluetoothScan,
  BluetoothSignal,
  BluetoothState,
  bluetoothPairingDone,
  bluetoothStateValid,
  CABLE_ERROR_STATUS,
  CableChange,
  CableErrorCode,
  CableUse,
  HardwareDevice,
  HardwareKind,
  HardwareStatus,
  HostBluetoothOutput,
  HostBluetoothPairingOutput,
  HostBluetoothScanOutput,
  HostHardware,
  HostHardwareOutput,
  HostNetwork,
  HostNetworkOutput,
  HostWifiJoinInput,
  HostWifiScanOutput,
  hardwareProblems,
  NetworkChange,
  NetworkChangeFailure,
  NetworkChangePhase,
  networkChangeDone,
  ServerMove,
  sameSubnet,
  ssidValid,
  WIFI_ERROR_STATUS,
  WifiErrorCode,
  WifiNetwork,
  WifiScan,
  WifiSecurity,
  WifiSignal,
} from '@whombat/protocol/session';
