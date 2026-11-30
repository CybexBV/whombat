/**
 * The words `@whombat/client` and `@whombat/core` build per language (`managedText(locale)`, `deskText(locale)`, …)
 * under the names of their English constants (`MANAGED_TEXT`, `DESK_TEXT`, …), read in the page's language when used. A screen switches by
 * importing them from here instead of the package. A module-level alias (`const T = BACKUP_OPTIONS_TEXT.detail`) stays
 * live too: every object inside reads the page's language at the moment it is read. A language change draws the app's
 * screens again (`LanguageBoundary`), so each read picks the new one.
 */
import {
  automationPageText,
  automationWaitingText,
  avatarCopy,
  backupFileText,
  bluetoothText,
  cardFrameWords,
  councilSetupWords,
  councilWords,
  decisionActionHints,
  delegationAiWords,
  delegationWords,
  featureCardText,
  findMyWatchWords,
  gatewayText,
  hardwareText,
  historyWords,
  jobResultWords,
  jobWords,
  keepQuietWords,
  limitWords,
  localModelText,
  lookPlanWords,
  looksAheadText,
  mailText,
  memoryText,
  movedCardWords,
  networkText,
  onePasswordAppText,
  promptWords,
  quietToasts,
  shareText,
  tailscaleText,
  teamReportWords,
  threadStageWords,
  vaultAskKeyIn,
  vaultAuthLabels,
  vaultMcpMoveText,
  vaultRowText,
  vaultTotpText,
} from '@whombat/client';
import {
  accountTierLabels,
  catalogReasonText,
  connectFormText,
  nextcloudWaitText,
  serviceLoginWaitText,
  settingsConnectionsText,
  signInAgainText,
} from '@whombat/client/connections';
import { deskScreensText, deskText } from '@whombat/client/desk';
import {
  commandCopy,
  dashboardRangeWords,
  findMyTimelineWords,
  findMyWords,
  guestStateWords,
  hostOptions,
  macWords,
  notificationWords,
  repointText,
  signInCopy,
  taskStatusWords,
  temporaryWords,
  updatesWords,
  windowsCopy,
} from '@whombat/client/hosts';
import {
  accountsText,
  accountText,
  addText,
  backupLookText,
  backupOptionsText,
  backupPlacesText,
  backupSetupText,
  boxMenuText,
  boxSetupText,
  channelText,
  communityText,
  hermesWords,
  homeText,
  kitBackupText,
  linkText,
  managedText,
  ownAddressWords,
  ownNameText,
  passkeyCopy,
  passkeySetupText,
  personalPasskeyWords,
  reachChoiceText,
  reachText,
  remoteHelpText,
  remoteHelpWords,
  signInNewText,
  switcherCopy,
  thisWhombatText,
  whombatLinkText,
  whombatNameText,
} from '@whombat/client/managed';
import { githubSignInText, refusalText, signinStates, signinText, sourceText } from '@whombat/client/signins';
import { skillHubText, skillLibraryText } from '@whombat/client/skill-library';
import { voiceText } from '@whombat/client/voice';
import {
  aheadWords,
  automationPlanStateLabels,
  deploymentHowLabels,
  deskWords,
  deviceTierLabels,
  emojiGroupLabels,
  newsKindWords,
  newsWords,
  placeSettingWords,
  prFileShownText,
  prStatusLabels,
  reviewStateLabels,
  scheduleCopyWords,
  scheduleStatusLabels,
  trackerStatusLabels,
  turnFailureLabels,
} from '@whombat/core';
import { backupCopy, backupOnDifferentLabels } from '@whombat/core/backup';
import { commandAllowancesCopy } from '@whombat/core/commands';
import {
  backupPlaceText,
  connectorProviderLabels,
  feedbackAssessmentStateLabels,
  feedbackOutcomeLabels,
  feedbackStatusLabels,
  providerLabels,
} from '@whombat/core/domain';
import { engineProblemCopy, hostRangeLabels } from '@whombat/core/text';
import {
  onePasswordWords,
  vaultCopy,
  vaultKeysCopy,
  vaultSshCopy,
  vaultSshFieldText,
  vaultSshKeyTypeLabels,
  vaultSshProductionCopy,
} from '@whombat/core/vault';
import { currentLocale } from './provider';

type Path = readonly PropertyKey[];

function isTree(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function at(root: unknown, path: Path): unknown {
  let value = root;
  for (const key of path) value = isTree(value) ? Reflect.get(value, key) : undefined;
  return value;
}

/** The package's words under one name, read in the page's language at every use. */
export function liveText<T extends object>(make: (locale?: string) => T): T {
  const english = make();
  let cache: { tag: string | undefined; words: T } = { tag: undefined, words: english };
  const now = (): T => {
    const tag = currentLocale();
    if (cache.tag !== tag) cache = { tag, words: tag ? make(tag) : english };
    return cache.words;
  };
  const branches = new Map<string, object>();
  const branch = (path: Path): object => {
    const id = path.map(String).join('\u0000');
    const known = branches.get(id);
    if (known) return known;
    const target = at(english, path);
    const made = new Proxy(isTree(target) ? target : {}, {
      get(_target, key) {
        const value = at(now(), [...path, key]);
        return isTree(value) ? branch([...path, key]) : value;
      },
    });
    branches.set(id, made);
    return made;
  };
  return branch([]) as T;
}

export const MANAGED_TEXT = liveText(managedText);
export const ACCOUNTS_TEXT = liveText(accountsText);
export const BACKUP_SETUP_TEXT = liveText(backupSetupText);
export const BACKUP_LOOK_TEXT = liveText(backupLookText);
export const BACKUP_OPTIONS_TEXT = liveText(backupOptionsText);
export const BACKUP_PLACES_TEXT = liveText(backupPlacesText);
export const THIS_WHOMBAT_TEXT = liveText(thisWhombatText);
export const HERMES_WORDS = liveText(hermesWords);
export const WHOMBAT_NAME_TEXT = liveText(whombatNameText);
export const PASSKEY_SETUP_TEXT = liveText(passkeySetupText);
export const REMOTE_HELP_TEXT = liveText(remoteHelpText);
export const REMOTE_HELP_WORDS = liveText(remoteHelpWords);
export const OWN_NAME_TEXT = liveText(ownNameText);
export const DESK_TEXT = liveText(deskText);
export const DESK_SCREENS_TEXT = liveText(deskScreensText);
/** Why the kit left its backup section out, on the screen (the kit itself stays English). */
export const KIT_GAP_TEXT = liveText(kitBackupText);
export const AUTOMATION_PAGE_TEXT = liveText(automationPageText);
export const AUTOMATION_WAITING_TEXT = liveText(automationWaitingText);
export const AVATAR_COPY = liveText(avatarCopy);
export const CARD_FRAME_WORDS = liveText(cardFrameWords);
export const COUNCIL_SETUP_WORDS = liveText(councilSetupWords);
export const COUNCIL_WORDS = liveText(councilWords);
export const DELEGATION_AI_WORDS = liveText(delegationAiWords);
export const DELEGATION_WORDS = liveText(delegationWords);
export const FEATURE_CARD_TEXT = liveText(featureCardText);
export const FIND_MY_WATCH_WORDS = liveText(findMyWatchWords);
export const GATEWAY_TEXT = liveText(gatewayText);
export const HISTORY_WORDS = liveText(historyWords);
export const JOB_RESULT_WORDS = liveText(jobResultWords);
export const JOB_WORDS = liveText(jobWords);
export const KEEP_QUIET_WORDS = liveText(keepQuietWords);
export const LIMIT_WORDS = liveText(limitWords);
export const LOCAL_MODEL_TEXT = liveText(localModelText);
export const LOOKS_AHEAD_TEXT = liveText(looksAheadText);
export const LOOK_PLAN_WORDS = liveText(lookPlanWords);
export const MEMORY_TEXT = liveText(memoryText);
export const MOVED_CARD_WORDS = liveText(movedCardWords);
export const ONEPASSWORD_APP_TEXT = liveText(onePasswordAppText);
export const PROMPT_WORDS = liveText(promptWords);
export const QUIET_TOASTS = liveText(quietToasts);
export const SHARE_TEXT = liveText(shareText);
export const THREAD_STAGE_WORDS = liveText(threadStageWords);
export const VAULT_ASK_KEY_IN = liveText(vaultAskKeyIn);
export const VAULT_MCP_MOVE_TEXT = liveText(vaultMcpMoveText);
export const VAULT_TOTP_TEXT = liveText(vaultTotpText);
export const CATALOG_REASON_TEXT = liveText(catalogReasonText);
export const CONNECT_FORM_TEXT = liveText(connectFormText);
export const NEXTCLOUD_WAIT_TEXT = liveText(nextcloudWaitText);
export const SERVICE_LOGIN_WAIT_TEXT = liveText(serviceLoginWaitText);
export const SETTINGS_CONNECTIONS_TEXT = liveText(settingsConnectionsText);
export const SIGN_IN_AGAIN_TEXT = liveText(signInAgainText);
export const DESK_WORDS = liveText(deskWords);
export const COMMAND_COPY = liveText(commandCopy);
export const FIND_MY_TIMELINE_WORDS = liveText(findMyTimelineWords);
export const FIND_MY_WORDS = liveText(findMyWords);
export const MAC_WORDS = liveText(macWords);
export const REPOINT_TEXT = liveText(repointText);
export const SIGN_IN_COPY = liveText(signInCopy);
export const TEMPORARY_WORDS = liveText(temporaryWords);
export const UPDATES_WORDS = liveText(updatesWords);
export const WINDOWS_COPY = liveText(windowsCopy);
export const ACCOUNT_TEXT = liveText(accountText);
export const ADD_TEXT = liveText(addText);
export const BOX_MENU_TEXT = liveText(boxMenuText);
export const BOX_SETUP_TEXT = liveText(boxSetupText);
export const CHANNEL_TEXT = liveText(channelText);
export const COMMUNITY_TEXT = liveText(communityText);
export const HOME_TEXT = liveText(homeText);
export const LINK_TEXT = liveText(linkText);
/** Whombat Link's words on the account site (`/link`, Your Whombats). */
export const WHOMBAT_LINK_TEXT = liveText(whombatLinkText);
export const REACH_CHOICE_TEXT = liveText(reachChoiceText);
export const REACH_TEXT = liveText(reachText);
export const SIGN_IN_NEW_TEXT = liveText(signInNewText);
export const SWITCHER_COPY = liveText(switcherCopy);
export const REFUSAL_TEXT = liveText(refusalText);
export const SIGNIN_TEXT = liveText(signinText);
export const GITHUB_SIGNIN_TEXT = liveText(githubSignInText);
export const VAULT_ROW_TEXT = liveText(vaultRowText);
export const SOURCE_TEXT = liveText(sourceText);
export const SKILL_HUB_TEXT = liveText(skillHubText);
export const SKILL_LIBRARY_TEXT = liveText(skillLibraryText);
export const VOICE_TEXT = liveText(voiceText);
export const LOOKS_AHEAD_WORDS = liveText(aheadWords);
export const NEWS_WORDS = liveText(newsWords);
export const PLACE_SETTING_WORDS = liveText(placeSettingWords);
export const COMMAND_ALLOWANCES_COPY = liveText(commandAllowancesCopy);
export const VAULT_KEYS_COPY = liveText(vaultKeysCopy);
export const VAULT_SSH_COPY = liveText(vaultSshCopy);
export const VAULT_SSH_FIELD_TEXT = liveText(vaultSshFieldText);
export const VAULT_SSH_PRODUCTION_COPY = liveText(vaultSshProductionCopy);
export const BACKUP_FILE_TEXT = liveText(backupFileText);
export const BLUETOOTH_TEXT = liveText(bluetoothText);
export const DECISION_ACTION_HINTS = liveText(decisionActionHints);
export const HARDWARE_TEXT = liveText(hardwareText);
export const MAIL_TEXT = liveText(mailText);
export const NETWORK_TEXT = liveText(networkText);
export const TAILSCALE_TEXT = liveText(tailscaleText);
export const VAULT_AUTH_LABELS = liveText(vaultAuthLabels);
export const ACCOUNT_TIER_LABELS = liveText(accountTierLabels);
export const DASHBOARD_RANGE_WORDS = liveText(dashboardRangeWords);
export const GUEST_STATE_WORDS = liveText(guestStateWords);
export const TASK_STATUS_WORDS = liveText(taskStatusWords);
export const OWN_ADDRESS_TEXT = liveText(ownAddressWords);
export const PASSKEY_COPY = liveText(passkeyCopy);
export const PERSONAL_PASSKEY_TEXT = liveText(personalPasskeyWords);
export const SIGNIN_STATES = liveText(signinStates);
export const DEPLOYMENT_HOW_LABELS = liveText(deploymentHowLabels);
export const DEVICE_TIER_LABELS = liveText(deviceTierLabels);
export const EMOJI_GROUP_LABELS = liveText(emojiGroupLabels);
export const PR_FILE_SHOWN_TEXT = liveText(prFileShownText);
export const PR_STATUS_LABELS = liveText(prStatusLabels);
export const REVIEW_STATE_LABELS = liveText(reviewStateLabels);
export const SCHEDULE_COPY = liveText(scheduleCopyWords);
export const SCHEDULE_STATUS_LABELS = liveText(scheduleStatusLabels);
export const TRACKER_STATUS_LABELS = liveText(trackerStatusLabels);
export const TURN_FAILURE_LABELS = liveText(turnFailureLabels);
export const CONNECTOR_PROVIDER_LABELS = liveText(connectorProviderLabels);
export const FEEDBACK_OUTCOME_LABELS = liveText(feedbackOutcomeLabels);
export const FEEDBACK_STATUS_LABELS = liveText(feedbackStatusLabels);
export const PROVIDER_LABELS = liveText(providerLabels);
export const ENGINE_PROBLEM_COPY = liveText(engineProblemCopy);
export const HOST_RANGE_LABELS = liveText(hostRangeLabels);
export const BACKUP_COPY = liveText(backupCopy);
export const BACKUP_ON_DIFFERENT_LABELS = liveText(backupOnDifferentLabels);
export const BACKUP_PLACE_TEXT = liveText(backupPlaceText);
export const ONEPASSWORD_WORDS = liveText(onePasswordWords);
export const TEAM_REPORT_WORDS = liveText(teamReportWords);
export const AUTOMATION_PLAN_STATE_LABELS = liveText(automationPlanStateLabels);
export const FEEDBACK_ASSESSMENT_STATE_LABELS = liveText(feedbackAssessmentStateLabels);
export const NEWS_KIND_WORDS = liveText(newsKindWords);
export const VAULT_SSH_KEY_TYPE_LABELS = liveText(vaultSshKeyTypeLabels);
export const VAULT_COPY = liveText(vaultCopy);
export const NOTIFICATION_WORDS = liveText(notificationWords);
export const HOST_OPTIONS = liveText(hostOptions);
