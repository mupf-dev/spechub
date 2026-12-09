import { t } from '../i18n';
import { lineDiff } from '../lib/textdiff';

/** Old and new text side by side plus a line-level diff for changed text. */
export function TextDiff({ before, after }: { before: string | null; after: string | null }) {
  if (before === after) return <pre className="text">{after || t('common.empty')}</pre>;
  if (before === null || before === '') return <pre className="text added">{after}</pre>;
  if (after === null || after === '') return <pre className="text removed">{before}</pre>;
  const ops = lineDiff(before, after);
  return (
    <div className="textdiff">
      <div className="cols">
        <div>
          <div className="muted small">{t('diff.old')}</div>
          <pre className="text removed">{before}</pre>
        </div>
        <div>
          <div className="muted small">{t('diff.new')}</div>
          <pre className="text added">{after}</pre>
        </div>
      </div>
      <details>
        <summary>{t('diff.lines')}</summary>
        <pre className="lines">
          {ops.map((o, i) => (
            <span key={i} className={`line ${o.op}`}>
              {o.op === 'add' ? '+ ' : o.op === 'del' ? '- ' : '  '}
              {o.text}
              {'\n'}
            </span>
          ))}
        </pre>
      </details>
    </div>
  );
}
