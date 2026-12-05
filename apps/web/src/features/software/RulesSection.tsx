/**
 * Settings → Software development → Standing rules: pull first, full access, and the usual finish line per repository
 * (picked from T3 Code's projects' repositories, or typed as owner/name).
 */
import { SOFTWARE_REPOS_MAX, type SoftwareFinishLine, type SoftwareRules } from '@whombat/core';
import { Plus, X } from 'lucide-react';
import { useId } from 'react';
import { Button, IconButton } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { SectionLabel } from '../../components/SectionLabel';
import { SegmentedControl } from '../../components/SegmentedControl';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import settings from '../settings/SettingsScreen.module.css';
import s from './Software.module.css';
import { REPO_PATTERN } from './softwareModel';

const FINISH_LINES: readonly SoftwareFinishLine[] = ['pr', 'landed', 'beta'];

interface RulesProps {
  rules: SoftwareRules;
  /** The repositories T3 Code's projects work in, to pick from. */
  repos: readonly string[];
  onChange: (update: (r: SoftwareRules) => SoftwareRules) => void;
  onAddRepo: () => void;
}

export function RulesSection({ rules, repos, onChange, onAddRepo }: RulesProps) {
  const { t } = useWebI18n();
  const ids = useId();
  const setLine = (i: number, patch: Partial<SoftwareRules['finishLines'][number]>) =>
    onChange((r) => ({ ...r, finishLines: r.finishLines.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));

  return (
    <section className={settings.section} aria-labelledby={`${ids}-title`} data-software-rules="">
      <SectionLabel as="h2" id={`${ids}-title`}>
        {t('sw.rules.title')}
      </SectionLabel>
      <div className={settings.card}>
        <SwitchRow
          label={t('sw.rules.pullFirst')}
          hint={t('sw.rules.pullFirstHint')}
          checked={rules.pullFirst}
          onChange={(pullFirst) => onChange((r) => ({ ...r, pullFirst }))}
        />
        <SwitchRow
          label={t('sw.rules.fullAccess')}
          hint={t('sw.rules.fullAccessHint')}
          checked={rules.fullAccess}
          onChange={(fullAccess) => onChange((r) => ({ ...r, fullAccess }))}
        />
        <div className={cx(settings.row, settings.lastRow, s.finish)} data-software-finish-lines="">
          <span className={settings.rowMain}>
            <span className={settings.rowTitle}>{t('sw.rules.finishLines')}</span>
            <span className={settings.rowMeta}>{t('sw.rules.finishLinesHint')}</span>
          </span>
          {rules.finishLines.length === 0 ? <span className={s.quiet}>{t('sw.rules.noRepos')}</span> : null}
          <datalist id={`${ids}-repos`}>
            {repos.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
          {rules.finishLines.map((line, i) => {
            const name = line.repo.trim() || t('sw.rules.repo');
            const bad = line.repo.trim() !== '' && !REPO_PATTERN.test(line.repo.trim());
            return (
              // Rows keep their order; a repository is listed once.
              // biome-ignore lint/suspicious/noArrayIndexKey: a row being typed has no name of its own yet
              <div key={i} className={s.repoRow}>
                <Input
                  className={s.repo}
                  value={line.repo}
                  list={`${ids}-repos`}
                  placeholder={t('sw.rules.repoPlaceholder')}
                  aria-label={t('sw.rules.repo')}
                  invalid={bad}
                  spellCheck={false}
                  autoCapitalize="off"
                  onChange={(e) => setLine(i, { repo: e.target.value })}
                />
                <SegmentedControl<SoftwareFinishLine>
                  label={t('sw.rules.finishLine', { repo: name })}
                  role="radiogroup"
                  size="sm"
                  options={FINISH_LINES.map((f) => ({ value: f, label: t(`sw.rules.finish.${f}`) }))}
                  value={line.finishLine}
                  onChange={(finishLine) => setLine(i, { finishLine })}
                />
                <IconButton
                  label={t('sw.rules.removeRepo', { repo: name })}
                  className={s.remove}
                  onClick={() =>
                    onChange((r) => ({ ...r, finishLines: r.finishLines.filter((_, j) => j !== i) }))
                  }
                >
                  <Icon icon={X} size={14} />
                </IconButton>
              </div>
            );
          })}
          {rules.finishLines.length < SOFTWARE_REPOS_MAX ? (
            <Button
              variant="ghost"
              size="sm"
              className={s.add}
              iconStart={<Icon icon={Plus} size={14} />}
              onClick={onAddRepo}
            >
              {t('sw.rules.addRepo')}
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  const ids = useId();
  return (
    <div className={settings.row}>
      <span className={settings.rowMain}>
        <label className={settings.rowTitle} htmlFor={`${ids}-switch`}>
          {label}
        </label>
        <span className={settings.rowMeta} id={`${ids}-hint`}>
          {hint}
        </span>
      </span>
      <Toggle
        id={`${ids}-switch`}
        checked={checked}
        aria-describedby={`${ids}-hint`}
        onCheckedChange={onChange}
      />
    </div>
  );
}
