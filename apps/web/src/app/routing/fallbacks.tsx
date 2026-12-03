import { type ErrorComponentProps, useRouter } from '@tanstack/react-router';
import { useWebI18n } from '../../i18n/provider';
import { AuthLayout } from '../auth/AuthLayout';
import loginStyles from '../auth/AuthLayout.module.css';

export function NotFoundPage() {
  const { t } = useWebI18n();
  return (
    <AuthLayout
      kicker={t('notFound.kicker')}
      title={t('notFound.title')}
      sub={t('notFound.sub')}
      tip={t('notFound.tip')}
    >
      <div className={loginStyles.actions}>
        <a href="/" className={loginStyles.inlineLink}>
          {t('notFound.back')}
        </a>
      </div>
    </AuthLayout>
  );
}

export function ErrorPage({ reset }: ErrorComponentProps) {
  const { t } = useWebI18n();
  const router = useRouter();
  return (
    <AuthLayout
      kicker={t('errorPage.kicker')}
      title={t('errorPage.title')}
      sub={t('errorPage.sub')}
      tip={t('errorPage.tip')}
      figure="unplugged"
    >
      <div className={loginStyles.actions}>
        <button
          type="button"
          className={loginStyles.inlineLink}
          onClick={() => {
            reset();
            void router.invalidate();
          }}
        >
          {t('common.tryAgain')}
        </button>
      </div>
    </AuthLayout>
  );
}
