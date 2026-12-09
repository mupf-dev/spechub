import { describe, expect, it } from 'vitest';
import { de } from '../src/i18n/de';
import { en } from '../src/i18n/en';
import { format, placeholders } from '../src/i18n';

describe('message catalogues', () => {
  it('en has exactly the keys of de', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
  });

  it('no empty messages and identical placeholders per key', () => {
    for (const [key, text] of Object.entries(de)) {
      const other = en[key as keyof typeof de];
      expect(text.trim(), key).not.toBe('');
      expect(other.trim(), key).not.toBe('');
      expect(placeholders(other), key).toEqual(placeholders(text));
    }
  });

  it('covers every revision status, role, priority and change kind', () => {
    for (const s of ['draft', 'in_review', 'approved', 'superseded', 'rejected'])
      expect(de).toHaveProperty([`status.${s}`]);
    for (const r of ['admin', 'maintainer', 'contributor', 'reader'])
      expect(de).toHaveProperty([`role.${r}`]);
    for (const p of ['must', 'should', 'could']) expect(de).toHaveProperty([`priority.${p}`]);
    for (const c of ['added', 'removed', 'changed', 'unchanged', 'criteria'])
      expect(de).toHaveProperty([`change.${c}`]);
  });

  it('format replaces known placeholders and keeps unknown ones', () => {
    expect(format('r{n} von {who}', { n: 3 })).toBe('r3 von {who}');
    expect(format('ohne')).toBe('ohne');
  });
});
