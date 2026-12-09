import { useMemo } from 'react';
import { Link } from 'react-router';
import type { AuditActor, AuditEntryView } from '../api/types';
import { formatDate, t } from '../i18n';
import { chatOriginOfAudit } from '../lib/chat';
import { ChatBadge } from './chat';
import { HISTORY_TYPES, historyPath, jsonDiff, objectPath, showValue } from '../lib/audit';

/** Actor kind label (Mensch/Agent/System); unknown kinds are shown as delivered. */
export function actorKindLabel(kind: string): string {
  return kind === 'human' || kind === 'agent' || kind === 'system'
    ? t(`actor.${kind}` as const)
    : kind;
}

/** Kind badge for non-human actors ("Agent", "System"); humans get none. */
export function ActorBadge({ kind }: { kind: string }) {
  if (kind === 'human') return null;
  return <span className={`badge actor-${kind}`}>{actorKindLabel(kind)}</span>;
}

/** Name with kind badge, e.g. comment authors, question askers, revision authors. */
export function ActorName({ name, kind }: { name: string; kind: string }) {
  return (
    <span className="actor">
      {name}
      {kind !== 'human' && ' '}
      <ActorBadge kind={kind} />
    </span>
  );
}

/** Actor as "Mensch: Name" or "Agent: Label · Token <id>". */
export function ActorText({ actor }: { actor: AuditActor }) {
  return (
    <span className="actor">
      <span className={`badge actor-${actor.kind}`}>{actorKindLabel(actor.kind)}</span>{' '}
      {actor.label || actor.id || '–'}
      {actor.tokenId && (
        <span className="muted small"> · {t('actor.token', { id: actor.tokenId })}</span>
      )}
    </span>
  );
}

/** Expandable before/after diff of one audit entry. */
export function EntryChanges({ entry }: { entry: AuditEntryView }) {
  const changes = useMemo(() => jsonDiff(entry.before, entry.after), [entry]);
  return (
    <details className="audit-details">
      <summary>{t('audit.changes', { n: changes.length })}</summary>
      {changes.length === 0 ? (
        <p className="muted small">{t('audit.noChanges')}</p>
      ) : (
        <table className="table compact json-diff">
          <thead>
            <tr>
              <th>{t('audit.path')}</th>
              <th>{t('audit.before')}</th>
              <th>{t('audit.after')}</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((c) => (
              <tr key={c.path} className={`jd-${c.op}`}>
                <td>
                  <code>{c.path || '·'}</code>
                </td>
                <td>{c.op !== 'added' && <del>{showValue(c.before)}</del>}</td>
                <td>{c.op !== 'removed' && <ins>{showValue(c.after)}</ins>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <details>
        <summary className="small">{t('audit.raw')}</summary>
        <div className="textdiff">
          <div className="cols">
            <pre className="text removed">{JSON.stringify(entry.before ?? null, null, 2)}</pre>
            <pre className="text added">{JSON.stringify(entry.after ?? null, null, 2)}</pre>
          </div>
        </div>
      </details>
      {entry.requestId && (
        <p className="muted small">{t('audit.requestId', { id: entry.requestId })}</p>
      )}
    </details>
  );
}

/** Audit entries as dense table; `showObject` adds the object column (project audit page). */
export function AuditTable({
  project,
  entries,
  showObject,
}: {
  project: string;
  entries: AuditEntryView[];
  showObject: boolean;
}) {
  return (
    <table className="table audit">
      <thead>
        <tr>
          <th>{t('audit.at')}</th>
          <th>{t('audit.actor')}</th>
          <th>{t('audit.action')}</th>
          {showObject && <th>{t('audit.object')}</th>}
          <th>{t('audit.details')}</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => {
          const path = objectPath(project, e.objectType, e.objectId);
          return (
            <tr key={e.id}>
              <td className="nowrap">{formatDate(e.at)}</td>
              <td>
                <ActorText actor={e.actor} /> <ChatBadge origin={chatOriginOfAudit(e.after)} />
              </td>
              <td>
                <code>{e.action}</code>
              </td>
              {showObject && (
                <td>
                  <span className="muted small">{e.objectType}</span>{' '}
                  {path ? <Link to={path}>{e.objectId}</Link> : <code>{e.objectId}</code>}
                  {HISTORY_TYPES.includes(e.objectType) && (
                    <>
                      {' '}
                      <Link
                        className="small"
                        to={historyPath(e.projectKey ?? project, e.objectType, e.objectId)}
                      >
                        {t('history.title')}
                      </Link>
                    </>
                  )}
                </td>
              )}
              <td>
                <EntryChanges entry={e} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
