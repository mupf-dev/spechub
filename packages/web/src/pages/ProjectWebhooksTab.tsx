import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client';
import type { ProjectView } from '../api/types';
import { ErrorBox, Loading } from '../components/common';
import { Dialog } from '../components/Dialog';
import { copyText, useToast } from '../components/toast';
import { formatDate, t } from '../i18n';
import {
  eventLabel,
  WEBHOOK_EVENTS,
  webhooksApi,
  type WebhookEvent,
  type WebhookView,
  type WebhookWithSecret,
} from '../lib/webhooks';

/** Project tab "Webhooks" (REQ-1.24, ADR-12): project admins only. */
export function ProjectWebhooksTab({ project }: { project: ProjectView }) {
  const key = project.key;
  const qc = useQueryClient();
  const hooks = useQuery({ queryKey: ['webhooks', key], queryFn: () => webhooksApi.list(key) });
  const [secret, setSecret] = useState<{ url: string; secret: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['webhooks', key] });
  const change = useMutation({
    mutationFn: async (
      a:
        | { kind: 'toggle'; hook: WebhookView }
        | { kind: 'remove'; hook: WebhookView }
        | { kind: 'rotate'; hook: WebhookView },
    ) => {
      if (a.kind === 'toggle') return webhooksApi.update(key, a.hook, { active: !a.hook.active });
      if (a.kind === 'remove') return webhooksApi.remove(key, a.hook);
      const r = await webhooksApi.rotate(key, a.hook);
      setSecret({ url: r.url, secret: r.secret });
      return r;
    },
    onSuccess: () => void refresh(),
  });

  if (hooks.isPending) return <Loading />;
  if (hooks.error) {
    if (hooks.error instanceof ApiError && hooks.error.status === 403)
      return <p className="muted">{t('webhooks.forbidden')}</p>;
    return <ErrorBox error={hooks.error} onRetry={() => void hooks.refetch()} />;
  }

  return (
    <div>
      <p className="muted">{t('webhooks.lead')}</p>
      <ErrorBox error={change.error} />
      {hooks.data.length === 0 ? (
        <p className="muted">{t('webhooks.none')}</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>{t('webhooks.url')}</th>
              <th>{t('webhooks.events')}</th>
              <th>{t('webhooks.status')}</th>
              <th>{t('common.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {hooks.data.map((h) => (
              <tr key={h.id} className={h.active ? undefined : 'archived'}>
                <td>
                  <code>{h.url}</code>
                  {h.description && <div className="muted small">{h.description}</div>}
                </td>
                <td>{h.events.map(eventLabel).join(', ')}</td>
                <td>{t(h.active ? 'webhooks.active' : 'webhooks.inactive')}</td>
                <td className="actions">
                  <button
                    type="button"
                    aria-expanded={open === h.id}
                    onClick={() => setOpen(open === h.id ? null : h.id)}
                  >
                    {t('webhooks.deliveries')}
                  </button>
                  <button
                    type="button"
                    disabled={change.isPending}
                    onClick={() => change.mutate({ kind: 'toggle', hook: h })}
                  >
                    {t(h.active ? 'webhooks.disable' : 'webhooks.enable')}
                  </button>
                  <button
                    type="button"
                    disabled={change.isPending}
                    onClick={() =>
                      window.confirm(t('webhooks.confirmRotate')) &&
                      change.mutate({ kind: 'rotate', hook: h })
                    }
                  >
                    {t('webhooks.rotate')}
                  </button>
                  <button
                    type="button"
                    className="danger"
                    disabled={change.isPending}
                    onClick={() =>
                      window.confirm(t('webhooks.confirmDelete', { url: h.url })) &&
                      change.mutate({ kind: 'remove', hook: h })
                    }
                  >
                    {t('webhooks.delete')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <Deliveries projectKey={key} hookId={open} />}
      <CreateWebhook
        projectKey={key}
        onCreated={(r) => {
          setSecret({ url: r.url, secret: r.secret });
          void refresh();
        }}
      />
      {secret && (
        <SecretOnceDialog url={secret.url} secret={secret.secret} onClose={() => setSecret(null)} />
      )}
    </div>
  );
}

function CreateWebhook({
  projectKey,
  onCreated,
}: {
  projectKey: string;
  onCreated: (r: WebhookWithSecret) => void;
}) {
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>(['spec.revision.approved']);
  const create = useMutation({
    mutationFn: () => webhooksApi.create(projectKey, { url: url.trim(), events, description }),
    onSuccess: (r) => {
      setUrl('');
      setDescription('');
      onCreated(r);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <form className="form narrow" onSubmit={submit}>
      <h3>{t('webhooks.new')}</h3>
      <label>
        {t('webhooks.url')}
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com/spechub-hook"
          required
          maxLength={2000}
        />
      </label>
      <label>
        {t('webhooks.description')}
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={500}
        />
      </label>
      <fieldset>
        <legend>{t('webhooks.events')}</legend>
        {WEBHOOK_EVENTS.map((ev) => (
          <label key={ev} className="inline">
            <input
              type="checkbox"
              checked={events.includes(ev)}
              onChange={(e) =>
                setEvents(e.target.checked ? [...events, ev] : events.filter((x) => x !== ev))
              }
            />
            {eventLabel(ev)} <code className="muted small">{ev}</code>
          </label>
        ))}
      </fieldset>
      <p className="muted small">{t('webhooks.signatureHelp')}</p>
      <ErrorBox error={create.error} />
      <div className="actions">
        <button
          type="submit"
          className="primary"
          disabled={create.isPending || events.length === 0}
        >
          {t('webhooks.create')}
        </button>
      </div>
    </form>
  );
}

function Deliveries({ projectKey, hookId }: { projectKey: string; hookId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const qk = ['webhook-deliveries', projectKey, hookId];
  const list = useQuery({
    queryKey: qk,
    queryFn: () => webhooksApi.deliveries(projectKey, hookId),
  });
  const act = useMutation({
    mutationFn: (deliveryId: string | null) =>
      deliveryId === null
        ? webhooksApi.ping(projectKey, hookId)
        : webhooksApi.redeliver(projectKey, hookId, deliveryId),
    onSuccess: (d) => {
      toast(
        d.status === 'succeeded'
          ? t('webhooks.sent', { code: String(d.responseCode ?? '') })
          : t('webhooks.sendFailed', { error: d.lastError ?? '' }),
        d.status === 'succeeded' ? 'ok' : 'error',
      );
      void qc.invalidateQueries({ queryKey: qk });
    },
  });
  return (
    <section className="spec-section" aria-labelledby="deliveries-title">
      <div className="page-head">
        <h3 id="deliveries-title">{t('webhooks.deliveries')}</h3>
        <span className="actions">
          <button type="button" disabled={act.isPending} onClick={() => act.mutate(null)}>
            {t('webhooks.ping')}
          </button>
          <button type="button" onClick={() => void list.refetch()}>
            {t('webhooks.reload')}
          </button>
        </span>
      </div>
      <ErrorBox error={act.error} />
      {list.isPending && <Loading />}
      <ErrorBox error={list.error} onRetry={() => void list.refetch()} />
      {list.data &&
        (list.data.length === 0 ? (
          <p className="muted">{t('webhooks.noDeliveries')}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('webhooks.deliveryTime')}</th>
                <th>{t('webhooks.event')}</th>
                <th>{t('webhooks.status')}</th>
                <th>{t('webhooks.attempts')}</th>
                <th>{t('webhooks.response')}</th>
                <th>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((d) => (
                <tr key={d.id}>
                  <td>
                    <span title={d.id}>{formatDate(d.createdAt)}</span>
                  </td>
                  <td>{eventLabel(d.eventType)}</td>
                  <td>
                    <span className={`badge delivery-${d.status}`}>
                      {t(`webhooks.delivery.${d.status}` as const)}
                    </span>
                    {d.nextAttemptAt && (
                      <div className="muted small">
                        {t('webhooks.nextAttempt', { date: formatDate(d.nextAttemptAt) })}
                      </div>
                    )}
                  </td>
                  <td>{d.attempt}</td>
                  <td>
                    {d.responseCode ?? '–'}
                    {d.lastError && <div className="muted small">{d.lastError}</div>}
                  </td>
                  <td>
                    <button type="button" disabled={act.isPending} onClick={() => act.mutate(d.id)}>
                      {t('webhooks.redeliver')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
    </section>
  );
}

function SecretOnceDialog({
  url,
  secret,
  onClose,
}: {
  url: string;
  secret: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const ok = await copyText(secret);
    setCopied(ok);
    toast(ok ? t('webhooks.secretCopied') : t('context.copyFailed'), ok ? 'ok' : 'error');
  };
  return (
    <Dialog title={t('webhooks.secretTitle', { url })} onClose={onClose} dismissable={false}>
      <div className="alert warn" role="alert">
        <strong>{t('webhooks.secretWarning')}</strong>
        <p>{t('webhooks.signatureHelp')}</p>
      </div>
      <label className="token-field">
        {t('webhooks.secret')}
        <input
          readOnly
          value={secret}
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
          onClick={() =>
            (copied || window.confirm(t('webhooks.confirmCloseUncopied'))) && onClose()
          }
        >
          {t('webhooks.secretDone')}
        </button>
      </div>
    </Dialog>
  );
}
