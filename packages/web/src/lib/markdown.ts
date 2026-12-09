import MarkdownIt from 'markdown-it';

const SAFE_PROTOCOL = /^(https?:|mailto:)/i;
const HAS_PROTOCOL = /^[a-z][a-z0-9+.-]*:/i;

/** Allow http(s), mailto and relative links/anchors only. */
export function isSafeLink(url: string): boolean {
  const u = url.trim();
  if (u.startsWith('//')) return false; // protocol-relative: treat as external, unknown scheme
  if (!HAS_PROTOCOL.test(u)) return true;
  return SAFE_PROTOCOL.test(u);
}

const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
md.validateLink = isSafeLink;

const defaultLinkOpen =
  md.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]!;
  const href = String(token.attrGet('href') ?? '');
  if (HAS_PROTOCOL.test(href)) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer nofollow');
  }
  return defaultLinkOpen(tokens, idx, options, env, self);
};

/** Render Markdown to HTML; raw HTML is escaped, unsafe link schemes are dropped. */
export function renderMarkdown(src: string): string {
  return md.render(src);
}
