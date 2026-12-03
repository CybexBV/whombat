// Bundle-time stub aliased in place of `serialport` and `@serialport/bindings-cpp` so `@whombat/house` never
// loads a native serial addon. Integrations reach USB sticks via `ctx.serialBridge()` (`tcp://127.0.0.1:<port>`).

const DISABLED_MESSAGE =
  'Direct SerialPort access is disabled in @whombat/house; open USB sticks through ctx.serialBridge() using tcp://127.0.0.1:<port>.';

function throwDisabled(): never {
  throw new Error(DISABLED_MESSAGE);
}

export async function list(): Promise<never[]> {
  return [];
}

export interface SerialPortBindingStub {
  list(): Promise<never[]>;
  open(): Promise<never>;
}

const bindingStub: SerialPortBindingStub = {
  list,
  async open(): Promise<never> {
    throwDisabled();
  },
};

export function autoDetect(): SerialPortBindingStub {
  return bindingStub;
}

export const LinuxBinding = bindingStub;
export const DarwinBinding = bindingStub;
export const WindowsBinding = bindingStub;
export const Binding = bindingStub;

export class SerialPort {
  static readonly list = list;
  static readonly Binding = bindingStub;

  constructor(_options?: unknown, _openCallback?: unknown) {
    throwDisabled();
  }
}

export class SerialPortStream extends SerialPort {}
export class SerialPortMock extends SerialPort {}

export default SerialPort;
