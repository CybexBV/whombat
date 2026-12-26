import type { HomeRole } from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { HOME_LOCAL_VOICE_WORDS } from '../i18n/messages/homeLocalVoice';
import { clientTree } from '../i18n/tree';
import type { HomeAppApi } from './api';
import type { VoiceInput, VoiceRequest } from './localVoiceLanguage';

export function voiceWords(locale?: string | null) {
  return clientTree(locale, HOME_LOCAL_VOICE_WORDS);
}

export interface VoiceTurn {
  api: HomeAppApi;
  role: HomeRole;
  name: string;
  minor: number;
  now: () => number;
  current: () => boolean;
  words: ReturnType<typeof voiceWords>;
  view: HomeViewOptions;
}

export interface VoiceRef {
  id: string;
  kind: string;
  room: string | null;
  binding: string;
}

export interface VoiceContext {
  request?: VoiceRequest;
  refs?: VoiceRef[];
  picking?: boolean;
  suggestion?: boolean;
  other?: VoiceRef;
  charger?: { device: string; name: string };
  chargers?: { device: string; name: string }[];
  chargeQuestion?: Extract<VoiceInput, { kind: 'charger' }>;
  activate?: VoiceNext;
  prevent?: VoiceNext;
}

export type VoiceNext = (turn: VoiceTurn) => Promise<VoiceResponse>;

export interface VoiceResponse {
  kind: 'answer' | 'clarify' | 'preview' | 'done' | 'problem';
  text: string;
  lines?: string[];
  expiresAt?: number;
  context?: VoiceContext;
  advisor?: true;
  choices?: { label: string; run: VoiceNext }[];
  confirm?: { label: string; run: VoiceNext };
}

export const problem = (text: string, lines?: string[]): VoiceResponse => ({ kind: 'problem', text, lines });

export function uniqueLabels(labels: string[]) {
  return (
    new Set(labels.map((label) => label.toLowerCase().replace(/\s+/g, ' ').trim())).size === labels.length
  );
}
