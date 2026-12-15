import {
  AGENT_SCOPES,
  type AgentCatalogScope,
  type AgentProjectScope,
  type AgentScope,
  type AgentTokenView,
  type AgentView,
} from '../api/types';
import { t } from '../i18n';

// Scopes.

export const isAgentScope = (v: unknown): v is AgentScope =>
  typeof v === 'string' && (AGENT_SCOPES as string[]).includes(v);

/** "Lesen" / "Vorschlagen"; unknown values are shown as delivered. */
export const agentScopeLabel = (s: string) => (isAgentScope(s) ? t(`agentScope.${s}` as const) : s);

/** One-line explanation of what a scope allows (never approval rights, REQ-1.17). */
export const agentScopeHint = (s: string) =>
  isAgentScope(s) ? t(`agentScope.${s}.hint` as const) : '';

/** Scope of an agent in a project, or null when it has none. */
export function scopeIn(agent: Pick<AgentView, 'scopes'>, project: string): AgentScope | null {
  return agent.scopes.find((s) => s.project === project)?.scope ?? null;
}

/** Agents with a scope in the project (sorted by name); `onlyActive` drops disabled agents. */
export function agentsInProject(
  agents: AgentView[],
  project: string,
  onlyActive = false,
): (AgentView & { scope: AgentScope })[] {
  return agents
    .flatMap((a) => {
      const scope = scopeIn(a, project);
      return scope && !(onlyActive && a.disabledAt) ? [{ ...a, scope }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Agents that can still be assigned to the project (no scope there yet, not disabled). */
export const assignableAgents = (agents: AgentView[], project: string) =>
  agents
    .filter((a) => !a.disabledAt && scopeIn(a, project) === null)
    .sort((a, b) => a.name.localeCompare(b.name));

const asRecord = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};

/** Reads `{ project | projectKey | key, scope }` entries; anything else is dropped. */
function readScopes(v: unknown): AgentProjectScope[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => {
    const r = asRecord(x);
    const project = r.project ?? r.projectKey ?? r.key;
    return typeof project === 'string' && isAgentScope(r.scope)
      ? [{ project, scope: r.scope }]
      : [];
  });
}

/** Reads `{ catalog: KEY | null, scope }` entries (phase 7); anything else is dropped. */
function readCatalogScopes(v: unknown): AgentCatalogScope[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => {
    const r = asRecord(x);
    const catalog =
      typeof r.catalog === 'string' ? r.catalog : r.catalog == null ? null : undefined;
    return catalog !== undefined && isAgentScope(r.scope) ? [{ catalog, scope: r.scope }] : [];
  });
}

/**
 * Agent from the server in the shape the UI uses. The scopes may come as `scopes` or `projects`
 * (UI notes); `disabled: true` without `disabledAt` counts as disabled.
 */
export function normalizeAgent(raw: unknown): AgentView {
  const r = asRecord(raw);
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const disabledAt =
    typeof r.disabledAt === 'string' ? r.disabledAt : r.disabled === true ? 'disabled' : null;
  return {
    id: str(r.id),
    name: str(r.name),
    description: str(r.description),
    createdBy: typeof r.createdBy === 'string' ? r.createdBy : null,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : undefined,
    disabledAt,
    scopes: readScopes(r.scopes ?? r.projects),
    catalogScopes: readCatalogScopes(r.catalogScopes),
  };
}

// Tokens.

export const TOKEN_DEFAULT_DAYS = 90;
export const TOKEN_MAX_DAYS = 365;
const DAY = 86_400_000;

export type ExpiryCheck =
  | { ok: true; days: number; expiresAt: string }
  | { ok: false; error: 'invalid' | 'tooShort' | 'tooLong' };

/**
 * Validates the token lifetime in days (whole number, 1..365) and computes `expiresAt` from
 * `now`. Expiry is mandatory (ADR-6), so an empty value is invalid.
 */
export function checkTokenExpiry(days: string | number, now: Date = new Date()): ExpiryCheck {
  const text = String(days).trim();
  if (!/^\d+$/.test(text)) return { ok: false, error: 'invalid' };
  const n = Number(text);
  if (n < 1) return { ok: false, error: 'tooShort' };
  if (n > TOKEN_MAX_DAYS) return { ok: false, error: 'tooLong' };
  return { ok: true, days: n, expiresAt: new Date(now.getTime() + n * DAY).toISOString() };
}

export type TokenState = 'active' | 'expiring' | 'expired' | 'revoked';

/** Revoked wins over expired; "expiring" = active and at most 14 days left. */
export function tokenState(
  tok: Pick<AgentTokenView, 'expiresAt' | 'revokedAt'>,
  now: Date = new Date(),
): TokenState {
  if (tok.revokedAt) return 'revoked';
  const exp = new Date(tok.expiresAt).getTime();
  if (Number.isNaN(exp)) return 'active';
  if (exp <= now.getTime()) return 'expired';
  return exp - now.getTime() <= 14 * DAY ? 'expiring' : 'active';
}

/** Active tokens first (newest first), then expired/revoked ones. */
export function sortTokens(tokens: AgentTokenView[], now: Date = new Date()): AgentTokenView[] {
  const live = (x: AgentTokenView) => {
    const s = tokenState(x, now);
    return s === 'active' || s === 'expiring' ? 0 : 1;
  };
  return [...tokens].sort(
    (a, b) => live(a) - live(b) || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''),
  );
}

/**
 * The plaintext token from the create response. The contract only says it is returned once;
 * accepted: `token`, `plaintext` or `secret` as string (UI notes), or a bare string.
 */
export function plaintextToken(res: unknown): string | null {
  if (typeof res === 'string') return res.startsWith('sh_') ? res : null;
  const r = asRecord(res);
  for (const k of ['token', 'plaintext', 'secret']) {
    const v = r[k];
    if (typeof v === 'string' && v) return v;
  }
  const nested = asRecord(r.token);
  return typeof nested.plaintext === 'string' ? nested.plaintext : null;
}

// Context bundle preview.

/** Markdown of a context bundle response (text/markdown or `{ markdown }` as JSON). */
export function bundleMarkdown(res: unknown): string {
  if (typeof res === 'string') return res;
  const md = asRecord(res).markdown;
  return typeof md === 'string' ? md : '';
}

export type PreviewMode = 'rendered' | 'raw';
export type BundlePreview = { open: boolean; mode: PreviewMode };
export type BundlePreviewAction =
  { type: 'open' } | { type: 'close' } | { type: 'toggle' } | { type: 'mode'; mode: PreviewMode };

export const initialPreview: BundlePreview = { open: false, mode: 'rendered' };

/** State of the "anzeigen" dialog: opens rendered, keeps the last mode while closed. */
export function previewReducer(state: BundlePreview, action: BundlePreviewAction): BundlePreview {
  switch (action.type) {
    case 'open':
      return { ...state, open: true };
    case 'close':
      return { ...state, open: false };
    case 'toggle':
      return { ...state, mode: state.mode === 'rendered' ? 'raw' : 'rendered' };
    case 'mode':
      return state.mode === action.mode ? state : { ...state, mode: action.mode };
  }
}

// Connect help.

export const TOKEN_PLACEHOLDER = '<TOKEN>';

export type ConnectInfo = {
  /** Absolute MCP URL, or the relative path `/mcp` when the server does not announce one. */
  mcpUrl: string;
  /** True when `mcpUrl` is only the relative fallback. */
  relative: boolean;
  restBase: string;
  command: string;
};

/** MCP URL (from `/auth/config` `mcpUrl`), REST base and an example `claude mcp add` command. */
export function connectInfo(mcpUrl: string | null | undefined, origin: string): ConnectInfo {
  const base = origin.replace(/\/+$/, '');
  const url = mcpUrl?.trim();
  const mcp = url || '/mcp';
  return {
    mcpUrl: mcp,
    relative: !url,
    restBase: `${base}/api/v1`,
    command: `claude mcp add --transport http spechub ${url || `${base}/mcp`} --header "Authorization: Bearer ${TOKEN_PLACEHOLDER}"`,
  };
}
