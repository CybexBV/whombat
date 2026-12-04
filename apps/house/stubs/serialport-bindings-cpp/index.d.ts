/** The shapes zigbee-herdsman's typings take from `@serialport/bindings-cpp` (`@serialport/bindings-interface`). */
export interface PortInfo {
  path: string;
  manufacturer: string | undefined;
  serialNumber: string | undefined;
  pnpId: string | undefined;
  locationId: string | undefined;
  productId: string | undefined;
  vendorId: string | undefined;
}

export interface SetOptions {
  brk?: boolean;
  cts?: boolean;
  dsr?: boolean;
  dtr?: boolean;
  rts?: boolean;
}

/** A binding that lists no ports and refuses to open one: serial sticks go through the house service's serial bridge. */
export interface NoNativeSerialBinding {
  list(): Promise<PortInfo[]>;
  open(options: unknown): Promise<never>;
}

/** The error opening a port gives. */
export declare const NO_NATIVE_SERIAL: string;
export declare function list(): Promise<PortInfo[]>;
export declare function autoDetect(): NoNativeSerialBinding;
export declare const Binding: NoNativeSerialBinding;
export declare const LinuxBinding: NoNativeSerialBinding;
export declare const DarwinBinding: NoNativeSerialBinding;
export declare const WindowsBinding: NoNativeSerialBinding;

/** `serialport`'s port classes, as the House bundle sees them: making one throws {@link NO_NATIVE_SERIAL}. */
export declare class SerialPort {
  constructor(options?: unknown, openCallback?: unknown);
  static list(): Promise<PortInfo[]>;
  static readonly Binding: NoNativeSerialBinding;
}
export declare class SerialPortStream extends SerialPort {}
export declare class SerialPortMock extends SerialPort {}
