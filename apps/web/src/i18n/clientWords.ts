/**
 * The words `@whombat/client` and `@whombat/core` build per language (`managedText(locale)`, `deskText(locale)`, …)
 * under the names of their English constants (`MANAGED_TEXT`, `DESK_TEXT`, …), read in the page's language when used. A screen switches by
 * importing them from here instead of the package. A module-level alias (`const T = BACKUP_OPTIONS_TEXT.detail`) stays
 * live too: every object inside reads the page's language at the moment it is read. A language change draws the app's
 * screens again (`LanguageBoundary`), so each read picks the new one.
 *
 * The words live in `./clientWords/`, one file per package part. Code that loads before the first screen (the roots,
 * the shell, the account site) imports the one file it needs, so the page's first download doesn't carry the other
 * parts' words and the code behind them.
 */
export * from './clientWords/client';
export * from './clientWords/clientHost';
export * from './clientWords/connections';
export * from './clientWords/core';
export * from './clientWords/coreBackup';
export * from './clientWords/coreCommands';
export * from './clientWords/coreDomain';
export * from './clientWords/coreText';
export * from './clientWords/coreVault';
export * from './clientWords/desk';
export * from './clientWords/hosts';
export * from './clientWords/liveText';
export * from './clientWords/managed';
export * from './clientWords/signins';
export * from './clientWords/skillLibrary';
export * from './clientWords/voice';
