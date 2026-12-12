import { useAgentSetup, useRecheckAgentSetup } from '@whombat/client/react';
import {
  type AgentSetupStatus,
  agentsCanReply,
  engineProblem,
  type ProviderSetup,
} from '@whombat/core/domain';
import { formatAgo, providerStateLabel } from '@whombat/core/text';
import { Button } from '../../components/Button';
import { type DotTone, StatusDot } from '../../components/StatusDot';
import { ENGINE_PROBLEM_COPY, PROVIDER_LABELS } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import { GitHubNotice } from '../github/GitHubNotice';
import styles from './AiProviderPanel.module.css';

/**
 * This Whombat's AI provider status (`host.agents`): read at mount and when an agent changes (`agent.updated`, at
 * most once per 30 s); polled every 30 s only while agents can't reply (the shell's notice shows then), every 2 s while
 * a “Check again” is running and every 5 s where people are setting it up (`watch`). web-efficiency.md WE-06.
 */
export function useAgentSetupStatus(burrow: string | null, options: { watch?: boolean } = {}) {
  return useAgentSetup(burrow ? { params: { burrow } } : null, {
    retry: false,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data?.recheckPending) return 2_000;
      if (options.watch) return 5_000;
      return data && !agentsCanReply(data) ? 30_000 : false;
    },
  });
}

const TONES: Record<ProviderSetup['state'], DotTone> = {
  ready: 'ok',
  logged_out: 'warn',
  missing: 'bad',
  error: 'bad',
  unknown: 'mut',
};

/**
 * One provider as the runner found it: its name and its state in the contracts' words (ChatGPT's “Ready” without the
 * runner's version, CT-1451; chatgpt-no-client.md AP-5611, AP-5613, AP-5622), with what went wrong under it.
 */
export function ProviderRow({ setup }: { setup: ProviderSetup }) {
  const { tag: uiLocale } = useWebI18n();
  const label = providerStateLabel(setup, uiLocale);
  return (
    <div className={styles.row}>
      <div className={styles.head}>
        <StatusDot tone={TONES[setup.state]} size={8} label={label} />
        <span className={styles.main}>
          <span className={styles.name}>{PROVIDER_LABELS[setup.provider]}</span>
          <span className={styles.meta}>{label}</span>
        </span>
      </div>
      <ProviderReadiness setup={setup} />
    </div>
  );
}

/**
 * What went wrong with one provider, under its row (SS-03): the runner's own words when it didn't start. Installing and
 * signing in are the rows' own buttons (Settings → AI), never a command to type (hermes-engine-app.md AP-5324).
 */
export function ProviderReadiness({ setup }: { setup: ProviderSetup }) {
  return setup.state === 'error' && setup.detail ? <GitHubNotice text={setup.detail} /> : null;
}

type EngineStatus = Pick<AgentSetupStatus, 'runner' | 'hermes' | 'digger'>;

/** A disconnected runner has its own message. A working engine needs no warning about the other one. */
function reportedProblem(status: EngineStatus) {
  return status.runner.connected ? engineProblem(status) : null;
}

export function engineProblemText(status: EngineStatus): string | null {
  const problem = reportedProblem(status);
  return problem ? ENGINE_PROBLEM_COPY[problem] : null;
}

/**
 * The agent runner (`host.agents`): running on this machine, or how to start it; while what it runs turns on isn't
 * ready, the contracts' words for that under it (AP-5040).
 */
export function RunnerRow({ status }: { status: AgentSetupStatus }) {
  const { t } = useWebI18n();
  const problem = reportedProblem(status);
  const engine = problem ? ENGINE_PROBLEM_COPY[problem] : null;
  return (
    <div className={styles.row} data-engine-problem={problem ?? undefined}>
      <div className={styles.head}>
        <StatusDot
          tone={status.runner.connected ? (engine ? 'warn' : 'ok') : 'bad'}
          size={8}
          label={status.runner.connected ? t('srv.running') : t('srv.notRunning')}
        />
        <span className={styles.main}>
          <span className={styles.name}>{t('agent.runner')}</span>
          <span className={styles.meta}>
            {status.runner.connected ? t('agent.runnerRunning') : t('srv.notRunning')}
          </span>
        </span>
      </div>
      {!status.runner.connected ? (
        <GitHubNotice text={t('agent.runnerOff')} />
      ) : engine ? (
        <GitHubNotice text={engine} />
      ) : null}
    </div>
  );
}

/** Under the card: when the host was last checked, and “Check again” after you fixed something. */
export function ReadinessFooter({ burrow, status }: { burrow: string; status: AgentSetupStatus }) {
  const { t, tag } = useWebI18n();
  const recheck = useRecheckAgentSetup(burrow);
  const checking = recheck.isPending || status.recheckPending;
  return (
    <div className={styles.footer}>
      <span className={styles.meta}>
        {checking
          ? t('agent.checkingClients')
          : status.checkedAt
            ? t('connections.checked', { ago: formatAgo(status.checkedAt, new Date(), 'UTC', tag) })
            : null}
      </span>
      <Button
        variant="secondary"
        size="md"
        onClick={() => recheck.mutate()}
        disabled={checking || !status.runner.connected}
      >
        {t('common.checkAgain')}
      </Button>
    </div>
  );
}
