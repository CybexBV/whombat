'use strict';

// Whombat House reaches a serial stick only through the house service's serial bridge (`host.serial`, a loopback TCP
// port), never through a native serial binding. This one file stands in for `@serialport/bindings-cpp` in the install
// (zigbee-herdsman imports it at start) and for both `serialport` and `@serialport/bindings-cpp` in the House bundle
// (scripts/build.mjs aliases them here), so no native serial addon is installed, bundled or loaded, and both answer the
// same: listing ports finds none, and opening one fails plainly.
const NO_NATIVE_SERIAL =
  'The Whombat House service opens serial sticks only through its serial bridge (host.serial), never a native serial binding.';

async function list() {
  return [];
}

function refuse() {
  throw new Error(NO_NATIVE_SERIAL);
}

const NoNativeSerialBinding = {
  list,
  async open() {
    refuse();
  },
};

function autoDetect() {
  return NoNativeSerialBinding;
}

// `serialport`'s port classes: making one opens the port, so it fails the same way.
class SerialPort {
  constructor() {
    refuse();
  }
}
class SerialPortStream extends SerialPort {}
class SerialPortMock extends SerialPort {}

// The class itself is the export, so a default import of `serialport` gets `SerialPort` while `require(…).autoDetect()`
// and named imports find the rest on it.
module.exports = SerialPort;
module.exports.SerialPort = SerialPort;
module.exports.SerialPortStream = SerialPortStream;
module.exports.SerialPortMock = SerialPortMock;
module.exports.list = list;
module.exports.autoDetect = autoDetect;
module.exports.Binding = NoNativeSerialBinding;
module.exports.LinuxBinding = NoNativeSerialBinding;
module.exports.DarwinBinding = NoNativeSerialBinding;
module.exports.WindowsBinding = NoNativeSerialBinding;
module.exports.NO_NATIVE_SERIAL = NO_NATIVE_SERIAL;
