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

/** A binding whose `list` and `open` always reject: serial devices go through the house service's serial bridge. */
export interface NoNativeSerialBinding {
  list(): Promise<PortInfo[]>;
  open(options: unknown): Promise<never>;
}

export declare function autoDetect(): NoNativeSerialBinding;
