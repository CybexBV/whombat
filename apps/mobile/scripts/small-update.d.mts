export const KEY_ID: string;
export function fileName(bytes: Uint8Array): string;
export interface SmallUpdateFile {
  key: string;
  contentType: string;
  hash: string;
  url: string;
  fileExtension?: string;
}
export function smallUpdate(input: {
  app: string;
  version: string;
  versionCode: number;
  runtime: string;
  config: unknown;
  base: string;
  bundle: Uint8Array;
  size: number;
  assets: { key: string; type: string; bytes: Uint8Array }[];
  now: Date;
}): {
  id: string;
  createdAt: string;
  runtimeVersion: string;
  launchAsset: SmallUpdateFile;
  assets: SmallUpdateFile[];
  metadata: Record<string, never>;
  extra: unknown;
};
export function signed(text: string, privateKey: string | Uint8Array): string;
export function isSignedBy(text: string, header: string, certificate: string): boolean;
