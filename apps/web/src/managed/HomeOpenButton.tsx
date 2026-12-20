import { homeBoxPath } from '@whombat/client/home-box-app';
import type { HomeRow } from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { ArrowRight, KeyRound } from 'lucide-react';
import { Button, ButtonLink } from '../components/Button';
import { Icon } from '../components/Icon';
import { HOME_TEXT } from '../i18n/clientWords/managed';
import { currentLocale } from '../i18n/provider';

export function HomeOpenButton({
  row,
  displayName = row.name,
  size,
  variant,
  label,
  onOpen,
  onPrepare,
  onOpenBox,
  onOpenHomeBox,
  onClaimHome,
  className,
}: {
  row: HomeRow;
  displayName?: string;
  size: 'sm' | 'xl';
  variant: 'primary' | 'secondary';
  label: string;
  onOpen: (row: HomeRow) => void;
  onPrepare?: ((row: HomeRow) => void) | undefined;
  onOpenBox?: ((device: string, path?: string) => void) | undefined;
  onOpenHomeBox?: ((box: string) => void) | undefined;
  onClaimHome?: ((device: string) => void) | undefined;
  className?: string;
}) {
  const end = <Icon icon={ArrowRight} size={size === 'xl' ? 16 : 15} />;
  const signInWords = unifiedWords(currentLocale()).signIn;
  if (row.open?.kind === 'home_claim') {
    const device = row.open.device;
    return (
      <ButtonLink
        variant={variant}
        size={size}
        href={`/add?claim=${encodeURIComponent(device)}`}
        iconEnd={end}
        className={className}
        aria-label={`${HOME_TEXT.homeBox.claim} ${row.name}`}
        onClick={(event) => {
          onOpen(row);
          if (!onClaimHome) return;
          event.preventDefault();
          onClaimHome(device);
        }}
        data-testid="home-claim"
      >
        {HOME_TEXT.homeBox.claim}
      </ButtonLink>
    );
  }
  if (row.open?.kind === 'home') {
    const box = row.open.box;
    return (
      <ButtonLink
        variant={variant}
        size={size}
        href={homeBoxPath(box)}
        iconEnd={end}
        className={className}
        aria-label={HOME_TEXT.openName(row.name)}
        onClick={(event) => {
          onOpen(row);
          if (!onOpenHomeBox) return;
          event.preventDefault();
          onOpenHomeBox(box);
        }}
        data-testid="home-open"
      >
        {label}
      </ButtonLink>
    );
  }
  // An older organization's Whombat opens through this site's own way (below): it checks the Whombat is still the one
  // the directory names, and uses the connection started while Open was pointed at.
  const known = row.known?.enrolled && row.open?.kind !== 'here' ? row.known : null;
  if (known && onOpenBox)
    return (
      <Button
        variant={variant}
        size={size}
        iconEnd={end}
        className={className}
        aria-label={HOME_TEXT.openName(displayName)}
        onClick={() => {
          onOpen(row);
          onOpenBox(known.device);
        }}
        data-testid="home-open"
      >
        {label}
      </Button>
    );
  if (!row.open) return null;
  if (row.open.kind === 'unlock')
    return (
      <Button
        variant={variant}
        size={size}
        iconStart={<Icon icon={KeyRound} size={size === 'xl' ? 16 : 15} />}
        className={className}
        aria-label={signInWords.unlockName(displayName)}
        onClick={() => onOpen(row)}
        data-testid="home-unlock"
      >
        {size === 'xl' ? signInWords.unlockName(displayName) : signInWords.unlock}
      </Button>
    );
  if (row.open.kind === 'url')
    return (
      <ButtonLink
        variant={variant}
        size={size}
        href={row.open.url}
        iconEnd={end}
        className={className}
        aria-label={HOME_TEXT.openName(displayName)}
        onClick={() => onOpen(row)}
        data-testid="home-open"
      >
        {label}
      </ButtonLink>
    );
  return (
    <Button
      variant={variant}
      size={size}
      iconEnd={end}
      className={className}
      aria-label={HOME_TEXT.openName(displayName)}
      onPointerEnter={() => onPrepare?.(row)}
      onFocus={() => onPrepare?.(row)}
      onClick={() => onOpen(row)}
      data-testid="home-open"
    >
      {label}
    </Button>
  );
}
