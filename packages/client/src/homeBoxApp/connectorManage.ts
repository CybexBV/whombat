/** The same form on web and phone. Only the form holds answers, until its one submission. */
import type { ActionPermission, ConnectorSetup, DiscoveredDevice, HomeRole } from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_CONNECTOR_MANAGE_WORDS } from '../i18n/messages/homeConnectorManage';
import type { HomeConnection } from './connection';

export function connectorManageWords(locale?: string | null) {
  return clientTree(locale, HOME_CONNECTOR_MANAGE_WORDS);
}

export interface ConnectorManageHome {
  box: string;
  connection: HomeConnection;
  role: HomeRole | null;
}

export interface ConnectorManageField {
  key: string;
  label: string;
  secret: boolean;
  digits?: number;
  maxLength: number;
}

export interface ConnectorManageAction {
  action: string;
  label: string;
  note: string;
  hint: string | null;
  confirmedUses: number;
  choices: {
    permission: ActionPermission;
    label: string;
    selected: boolean;
    run: () => Promise<void>;
  }[];
}

interface Named {
  id: string;
  name: string;
}

export interface ConnectorRemovalImpact {
  devices: (Named & { roomName: string | null })[];
  routines: (Named & { on: boolean })[];
  scenes: Named[];
  helpers: Named[];
}

export type ConnectorManagePanel = {
  /** Mount a fresh form on every key. Neither a device ID nor a setup token. */
  key: string;
  title: string;
} & (
  | { kind: 'busy' }
  | {
      kind: 'install';
      name: string;
      model: string | null;
      address: string | null;
      error: string | null;
      submit: (placement?: { name?: string; room?: string | null }) => Promise<void>;
    }
  | {
      kind: 'step';
      connector: string;
      step: 'confirm' | 'fields' | 'press_button' | 'code_on_device' | 'wait';
      index: number;
      of: number;
      progress: string;
      detail: string | null;
      remaining: string | null;
      fields: ConnectorManageField[];
      error: string | null;
      primary: string | null;
      /** No submit button on a wait. Never reuse an earlier step's answers. */
      submit: ((answers?: Record<string, string>) => Promise<void>) | null;
    }
  | { kind: 'added'; devices: Named[] }
  | {
      kind: 'installed';
      version: string;
      notice: string | null;
      actions: ConnectorManageAction[];
      /** Open Learning devices for repairs and earlier versions. */
      learning: boolean;
      maintenance: string | null;
      refresh: () => Promise<void>;
      removalBlocked: string | null;
      reviewRemoval: (() => Promise<void>) | null;
    }
  | {
      kind: 'remove';
      impact: ConnectorRemovalImpact;
      back: () => Promise<void>;
      confirm: () => Promise<void>;
    }
  | { kind: 'removed'; notice: string | null }
  | {
      kind: 'error';
      detail: string;
      /** An owner may open Settings for Link. */
      settings: boolean;
      /** Opens a new review. Never resends a change. */
      again: (() => void) | null;
    }
);

export interface ConnectorManage {
  words: ReturnType<typeof connectorManageWords>;
  panel: ConnectorManagePanel | null;
  busy: boolean;
  /** Opens a review only. Home resolves the selected discovery on Add. */
  install: (item: DiscoveredDevice) => void;
  /** Reads the installed ConnectorRow by id. */
  manage: (connector: string) => Promise<void>;
  /**
   * Goes on with a setup the box already started, from an address the person typed. `again` opens that form filled in.
   */
  resume: (setup: ConnectorSetup, name: string, again: () => void) => void;
  close: () => void;
}
