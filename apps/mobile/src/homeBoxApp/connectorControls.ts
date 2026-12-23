/** What the connector pages can do, handed down by the screen that holds them (`HomeConnectorDirectory.tsx`). */
import type { HomeViewOptions } from '@whombat/client/home-box';
import type {
  ConnectorDirectoryAction,
  ConnectorDirectoryFamily,
  ConnectorDirectoryWords,
} from '@whombat/client/home-box-app';
import type { ConnectorDirectory } from '@whombat/client/home-box-app/react';

export interface DirectoryControls {
  d: ConnectorDirectory;
  w: ConnectorDirectoryWords;
  o: HomeViewOptions;
  available(action: ConnectorDirectoryAction): boolean;
  /** `go`: the person already read what to do first and said which one, so the look starts at once. */
  choose(action: ConnectorDirectoryAction, family?: ConnectorDirectoryFamily, go?: boolean): void;
  show(family: ConnectorDirectoryFamily): void;
  openDevice(device: string): void;
  devices(): void;
}
