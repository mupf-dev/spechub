import { useState } from 'react';
import { t } from '../i18n';
import { Markdown } from './common';
import { MarkdownEditor } from './MarkdownEditor';

/**
 * Labelled Markdown field with edit/preview toggle (REQ-1.26). Default export so pages can
 * lazy-load it together with CodeMirror.
 */
export default function MarkdownField({
  label,
  value,
  onChange,
  minLines = 4,
  placeholder,
  id,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  minLines?: number;
  placeholder?: string;
  id?: string;
}) {
  const [preview, setPreview] = useState(false);
  return (
    <div className="md-field">
      <div className="section-head">
        <span className="md-label" id={id ? `${id}-label` : undefined}>
          {label}
        </span>
        <button
          type="button"
          className="ghost small"
          aria-pressed={preview}
          onClick={() => setPreview((p) => !p)}
        >
          {preview ? t('editor.edit') : t('editor.preview')}
        </button>
      </div>
      {preview ? (
        <div className="md-preview">
          <Markdown source={value} />
        </div>
      ) : (
        <MarkdownEditor
          value={value}
          onChange={onChange}
          label={label}
          minLines={minLines}
          placeholder={placeholder}
          id={id}
        />
      )}
    </div>
  );
}
