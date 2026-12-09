import { useState } from 'react';
import { t } from '../i18n';
import { Dialog } from './Dialog';
import { copyText, useToast } from './toast';

/**
 * Shows a secret exactly once (one-time link or API key) with a copy button. Closing without
 * copying asks for confirmation; Escape does not close it.
 */
export function SecretOnceDialog({
  title,
  label,
  hint,
  value,
  onClose,
}: {
  title: string;
  label: string;
  hint: string;
  value: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const ok = await copyText(value);
    setCopied(ok);
    toast(ok ? t('secret.copied') : t('context.copyFailed'), ok ? 'ok' : 'error');
  };
  return (
    <Dialog title={title} onClose={onClose} dismissable={false}>
      <div className="alert warn" role="alert">
        <strong>{t('secret.onceWarning')}</strong>
        <p>{hint}</p>
      </div>
      <label className="token-field">
        {label}
        <input
          readOnly
          value={value}
          className="mono"
          onFocus={(e) => e.target.select()}
          autoFocus
          spellCheck={false}
        />
      </label>
      <div className="actions">
        <button type="button" className="primary" onClick={() => void copy()}>
          {t('common.copy')}
        </button>
        <button
          type="button"
          onClick={() => (copied || window.confirm(t('secret.confirmCloseUncopied'))) && onClose()}
        >
          {t('secret.done')}
        </button>
      </div>
    </Dialog>
  );
}
