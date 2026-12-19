/**
 * The words of a home's assistant page on the web and the phone around the choice itself (`homeAgentLinkWords` holds
 * those): the optional step after claiming, the Settings row, signing in or getting a Whombat, where a question starts,
 * the other ways Ask can work, and the phone's hand-off to the website.
 */
import { clientTree } from '../i18n/catalog';
import { HOME_AGENT_SETUP_WORDS } from '../i18n/messages/homeAgentSetup';

export const homeAssistantPageWords = (locale?: string | null) => clientTree(locale, HOME_AGENT_SETUP_WORDS);
