import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  startAuthentication,
  startRegistration,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import { api } from '../api/client';
import type { RecoveryCodes, SecondFactorStep, TotpEnrolment } from '../api/types';
import { t } from '../i18n';
import {
  cleanTotpInput,
  isReauthRequired,
  oidcReauthUrl,
  qrPath,
  reauthOptions,
  recoveryCodesText,
  validTotpCode,
} from '../lib/mfa';
import { ErrorBox, Loading } from './common';
import { Dialog } from './Dialog';
import { copyText, useToast } from './toast';

/** Second factor UI (REQ-1.33): QR, setup forms, recovery codes, sign-in step, step-up. */

export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = qrPath(text);
  return (
    <svg
      className="qr-code"
      viewBox={`0 0 ${size} ${size}`}
      width={size * 5}
      height={size * 5}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** The recovery codes, shown exactly once; closing needs an explicit confirmation. */
export function RecoveryCodesDialog({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const toast = useToast();
  const [saved, setSaved] = useState(false);
  const text = recoveryCodesText(codes, t('mfa.recovery.fileHeading'));
  const copy = async () => {
    const ok = await copyText(text);
    if (ok) setSaved(true);
    toast(ok ? t('secret.copied') : t('context.copyFailed'), ok ? 'ok' : 'error');
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'spechub-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
    setSaved(true);
  };
  return (
    <Dialog title={t('mfa.recovery.title')} onClose={onClose} dismissable={false}>
      <div className="alert warn" role="alert">
        <strong>{t('secret.onceWarning')}</strong>
        <p>{t('mfa.recovery.hint')}</p>
      </div>
      <ol className="recovery-codes mono">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ol>
      <div className="actions">
        <button type="button" className="primary" onClick={() => void copy()}>
          {t('common.copy')}
        </button>
        <button type="button" onClick={download}>
          {t('mfa.recovery.download')}
        </button>
        <button
          type="button"
          onClick={() => (saved || window.confirm(t('mfa.recovery.confirmClose'))) && onClose()}
        >
          {t('mfa.recovery.done')}
        </button>
      </div>
    </Dialog>
  );
}

function CodeInput({
  value,
  onChange,
  label,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  autoFocus?: boolean;
}) {
  return (
    <label>
      {label}
      <input
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={7}
        required
        value={value}
        onChange={(e) => onChange(cleanTotpInput(e.target.value))}
        autoFocus={autoFocus}
        className="mono"
      />
    </label>
  );
}

/** Authenticator app: start (QR + secret), then confirm with a current code. */
export function TotpSetup({
  start,
  confirm,
  onDone,
  onCancel,
}: {
  start: () => Promise<TotpEnrolment>;
  confirm: (code: string) => Promise<RecoveryCodes>;
  onDone: (codes: string[] | null) => void;
  onCancel?: () => void;
}) {
  const [enrolment, setEnrolment] = useState<TotpEnrolment | null>(null);
  const [code, setCode] = useState('');
  const begin = useMutation({ mutationFn: start, onSuccess: setEnrolment });
  const finish = useMutation({
    mutationFn: () => confirm(code),
    onSuccess: (r) => onDone(r.recoveryCodes),
    onError: () => setCode(''),
  });
  if (!enrolment) {
    return (
      <div className="stack">
        <p className="muted">{t('mfa.totp.lead')}</p>
        <ErrorBox error={begin.error} />
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={begin.isPending}
            onClick={() => begin.mutate()}
          >
            {t('mfa.totp.setup')}
          </button>
          {onCancel && (
            <button type="button" onClick={onCancel}>
              {t('common.cancel')}
            </button>
          )}
        </div>
      </div>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (validTotpCode(code)) finish.mutate();
  };
  return (
    <form className="form narrow" onSubmit={submit}>
      <p>{t('mfa.totp.scan')}</p>
      <QrCode text={enrolment.uri} label={t('mfa.totp.qrLabel')} />
      <details>
        <summary>{t('mfa.totp.manual')}</summary>
        <code className="mono secret-text">
          {enrolment.secret.replace(/(.{4})/g, '$1 ').trim()}
        </code>
      </details>
      <CodeInput value={code} onChange={setCode} label={t('mfa.totp.code')} autoFocus />
      <ErrorBox error={finish.error} />
      <div className="actions">
        <button
          type="submit"
          className="primary"
          disabled={finish.isPending || !validTotpCode(code)}
        >
          {t('mfa.totp.confirm')}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        )}
      </div>
    </form>
  );
}

/** Registers a passkey with a name (browser WebAuthn dialog). */
export function PasskeySetup({
  options,
  register,
  onDone,
  onCancel,
}: {
  options: () => Promise<PublicKeyCredentialCreationOptionsJSON>;
  register: (name: string, response: RegistrationResponseJSON) => Promise<RecoveryCodes>;
  onDone: (codes: string[] | null) => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState('');
  const add = useMutation({
    mutationFn: async () => {
      const optionsJSON = await options();
      const response = await startRegistration({ optionsJSON });
      return register(name.trim(), response);
    },
    onSuccess: (r) => {
      setName('');
      onDone(r.recoveryCodes);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate();
  };
  return (
    <form className="form narrow" onSubmit={submit}>
      <p className="muted">{t('mfa.passkey.lead')}</p>
      <label>
        {t('mfa.passkey.name')}
        <input
          required
          maxLength={100}
          value={name}
          placeholder={t('mfa.passkey.namePlaceholder')}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <ErrorBox error={add.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={add.isPending || !name.trim()}>
          {t('mfa.passkey.add')}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        )}
      </div>
    </form>
  );
}

async function passkeyAssertion(
  options: () => Promise<PublicKeyCredentialRequestOptionsJSON>,
): Promise<AuthenticationResponseJSON> {
  const optionsJSON = await options();
  return startAuthentication({ optionsJSON });
}

// ---------------------------------------------------------------------------------------------
// Second sign-in step

/**
 * After the password: confirm with a passkey, a TOTP code or a recovery code (`verify`), or set
 * up a factor the workspace requires (`enrol`). Recovery codes from the enrolment are shown
 * before the app starts.
 */
export function SecondFactorStepForm({
  step,
  onCancel,
}: {
  step: SecondFactorStep;
  onCancel: () => void;
}) {
  const qc = useQueryClient();
  const [codes, setCodes] = useState<string[] | null>(null);
  const signedIn = () => {
    qc.removeQueries({ queryKey: ['mfaPending'] });
    void qc.invalidateQueries({ queryKey: ['me'] });
  };
  if (codes) return <RecoveryCodesDialog codes={codes} onClose={signedIn} />;
  const enrolled = (c: string[] | null) => (c ? setCodes(c) : signedIn());
  return (
    <section className="card form" aria-labelledby="mfa-step-title">
      <h2 id="mfa-step-title">
        {step.next === 'verify' ? t('mfa.login.title') : t('mfa.enrol.title')}
      </h2>
      {step.next === 'verify' ? (
        <VerifyStep methods={step.methods} onSignedIn={signedIn} />
      ) : (
        <EnrolStep onDone={enrolled} />
      )}
      <p>
        <button type="button" className="ghost small" onClick={onCancel}>
          {t('mfa.login.back')}
        </button>
      </p>
    </section>
  );
}

function VerifyStep({
  methods,
  onSignedIn,
}: {
  methods: SecondFactorStep['methods'];
  onSignedIn: () => void;
}) {
  const [mode, setMode] = useState<'totp' | 'recovery'>(
    methods.includes('totp') ? 'totp' : 'recovery',
  );
  const [code, setCode] = useState('');
  const passkey = useMutation({
    mutationFn: async () => api.mfaPasskey(await passkeyAssertion(api.mfaPasskeyOptions)),
    onSuccess: onSignedIn,
  });
  const verify = useMutation({
    mutationFn: () => (mode === 'totp' ? api.mfaTotp(code) : api.mfaRecovery(code)),
    onSuccess: onSignedIn,
    onError: () => setCode(''),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    verify.mutate();
  };
  return (
    <>
      {methods.includes('passkey') && (
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={passkey.isPending}
            onClick={() => passkey.mutate()}
            autoFocus={!methods.includes('totp')}
          >
            {t('mfa.login.passkey')}
          </button>
        </div>
      )}
      <ErrorBox error={passkey.error} />
      {(methods.includes('totp') || mode === 'recovery') && (
        <form onSubmit={submit} className="stack">
          {mode === 'totp' ? (
            <CodeInput value={code} onChange={setCode} label={t('mfa.totp.code')} autoFocus />
          ) : (
            <label>
              {t('mfa.login.recoveryCode')}
              <input
                required
                autoComplete="off"
                spellCheck={false}
                className="mono"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
          )}
          <ErrorBox error={verify.error} />
          <div className="actions">
            <button
              type="submit"
              className={methods.includes('passkey') ? undefined : 'primary'}
              disabled={verify.isPending || (mode === 'totp' && !validTotpCode(code))}
            >
              {t('mfa.login.confirm')}
            </button>
          </div>
        </form>
      )}
      {methods.includes('recovery') && (
        <p className="muted small">
          <button
            type="button"
            className="ghost small"
            onClick={() => {
              setCode('');
              setMode(mode === 'totp' ? 'recovery' : 'totp');
            }}
            hidden={mode === 'recovery' && !methods.includes('totp')}
          >
            {mode === 'totp' ? t('mfa.login.useRecovery') : t('mfa.login.useTotp')}
          </button>
        </p>
      )}
    </>
  );
}

function EnrolStep({ onDone }: { onDone: (codes: string[] | null) => void }) {
  const [kind, setKind] = useState<'totp' | 'passkey' | null>(null);
  return (
    <>
      <p className="muted">{t('mfa.enrol.lead')}</p>
      {kind === null && (
        <div className="actions">
          <button type="button" className="primary" onClick={() => setKind('totp')}>
            {t('mfa.totp.title')}
          </button>
          <button type="button" onClick={() => setKind('passkey')}>
            {t('mfa.passkey.title')}
          </button>
        </div>
      )}
      {kind === 'totp' && (
        <TotpSetup
          start={api.enrolTotp}
          confirm={api.enrolTotpConfirm}
          onDone={onDone}
          onCancel={() => setKind(null)}
        />
      )}
      {kind === 'passkey' && (
        <PasskeySetup
          options={api.enrolPasskeyOptions}
          register={api.enrolPasskey}
          onDone={onDone}
          onCancel={() => setKind(null)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Re-authentication (step-up, 5 minutes)

/** Asks for the password or a second factor; OIDC users sign in again at the provider. */
export function ReauthDialog({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const me = useQuery({ queryKey: ['me'], queryFn: api.me });
  const status = useQuery({ queryKey: ['mfaStatus'], queryFn: api.mfaStatus });
  const [secret, setSecret] = useState('');
  const options = me.data ? reauthOptions(me.data.method, status.data) : [];
  const usesCode = options.includes('totp');
  const confirm = useMutation({
    mutationFn: () =>
      api.reauth(options.includes('dev') ? {} : usesCode ? { code: secret } : { password: secret }),
    onSuccess: onDone,
    onError: () => setSecret(''),
  });
  const passkey = useMutation({
    mutationFn: async () => api.reauthPasskey(await passkeyAssertion(api.reauthPasskeyOptions)),
    onSuccess: onDone,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    confirm.mutate();
  };
  let body: ReactNode;
  if (me.isPending || status.isPending) body = <Loading />;
  else if (options.includes('oidc')) {
    body = (
      <div className="actions">
        <a className="button primary" href={oidcReauthUrl(window.location.pathname)}>
          {t('mfa.reauth.oidc')}
        </a>
        <button type="button" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    );
  } else {
    body = (
      <form onSubmit={submit} className="stack">
        {options.includes('passkey') && (
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={passkey.isPending}
              onClick={() => passkey.mutate()}
            >
              {t('mfa.login.passkey')}
            </button>
          </div>
        )}
        <ErrorBox error={passkey.error} />
        {usesCode && (
          <CodeInput value={secret} onChange={setSecret} label={t('mfa.totp.code')} autoFocus />
        )}
        {options.includes('password') && (
          <label>
            {t('auth.password')}
            <input
              type="password"
              autoComplete="current-password"
              required
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              autoFocus
            />
          </label>
        )}
        <ErrorBox error={confirm.error} />
        <div className="actions">
          {(usesCode || options.includes('password') || options.includes('dev')) && (
            <button
              type="submit"
              className={options.includes('passkey') ? undefined : 'primary'}
              disabled={confirm.isPending || (usesCode && !validTotpCode(secret))}
            >
              {t('mfa.reauth.confirm')}
            </button>
          )}
          <button type="button" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    );
  }
  return (
    <Dialog title={t('mfa.reauth.title')} onClose={onCancel}>
      <p className="muted">{t('mfa.reauth.lead')}</p>
      {body}
    </Dialog>
  );
}

/**
 * Runs an action; if the server asks for a re-authentication (REAUTH_REQUIRED), shows the
 * dialog and retries once afterwards. Cancelling rejects with the original error.
 */
export function useReauth() {
  const qc = useQueryClient();
  const [ask, setAsk] = useState<{ done: () => void; cancel: () => void } | null>(null);
  const guard = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (!isReauthRequired(e)) throw e;
      await new Promise<void>((resolve, reject) =>
        setAsk({ done: resolve, cancel: () => reject(e) }),
      );
      return fn();
    }
  }, []);
  const dialog = ask ? (
    <ReauthDialog
      onDone={() => {
        setAsk(null);
        void qc.invalidateQueries({ queryKey: ['mfaStatus'] });
        ask.done();
      }}
      onCancel={() => {
        setAsk(null);
        ask.cancel();
      }}
    />
  ) : null;
  return { guard, dialog };
}
