import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { integrationSettings } from './secrets.ts';

/**
 * Outgoing webhook HTTP (ADR-12) with SSRF protection: only http(s); targets resolving to
 * private, loopback, link-local, CGNAT, multicast or reserved addresses are refused unless
 * WEBHOOK_ALLOW_PRIVATE is set. The check runs on the address actually connected to (custom
 * DNS lookup), so DNS rebinding between check and connect is not possible. Redirects are not
 * followed.
 */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** True for addresses webhooks must not reach (private, loopback, link-local, reserved …). */
export function isBlockedAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '');
  const v = isIP(ip);
  if (v === 4) return blocked.check(ip, 'ipv4');
  if (v === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return blocked.check(mapped[1]!, 'ipv4');
    return blocked.check(ip, 'ipv6');
  }
  return true;
}

export class BlockedTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedTargetError';
  }
}

/**
 * True if `host` is on the outbound allowlist (REQ-1.36): an exact host name, or a
 * `*.example.com` entry for its subdomains. An empty list allows every host.
 */
export function outboundHostAllowed(host: string, allowed: readonly string[]): boolean {
  if (allowed.length === 0) return true;
  const h = host
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  return allowed.some((entry) => {
    const e = entry.trim().toLowerCase();
    if (e.startsWith('*.')) return h.endsWith(e.slice(1)) && h.length > e.length - 1;
    return h === e.replace(/^\[|\]$/g, '');
  });
}

/**
 * Validates an outgoing URL (webhooks, catalog update sources) without network access:
 * http(s), no credentials, host on OUTBOUND_ALLOWED_HOSTS if configured, and no literal private
 * address or `localhost` unless private targets are allowed. Returns an error message.
 */
export function webhookUrlProblem(raw: string, allowPrivate: boolean): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'not a valid URL';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'only http and https URLs';
  if (url.username || url.password) return 'credentials in the URL are not allowed';
  if (!outboundHostAllowed(url.hostname, integrationSettings().outboundAllowedHosts ?? [])) {
    return 'host not in OUTBOUND_ALLOWED_HOSTS';
  }
  if (allowPrivate) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return 'private target not allowed';
  if (isIP(host) && isBlockedAddress(host)) return 'private target not allowed';
  return null;
}

/** DNS lookup that refuses blocked addresses (used for the actual connection). */
export function guardedLookup(allowPrivate: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '', 0);
      const list = addresses as LookupAddress[];
      const bad = allowPrivate ? undefined : list.find((a) => isBlockedAddress(a.address));
      if (bad || list.length === 0) {
        return callback(new BlockedTargetError(`target resolves to a blocked address`), '', 0);
      }
      if ((options as { all?: boolean }).all) return callback(null, list as never, 0);
      const first = list[0]!;
      return callback(null, first.address, first.family);
    });
  };
}

export type PostResult = {
  /** HTTP status, or null if no response was received. */
  status: number | null;
  /** Short error description for the delivery log (never contains headers or secrets). */
  error: string | null;
  durationMs: number;
};

const MAX_RESPONSE_BYTES = 64 * 1024;

/** POSTs a JSON body; resolves (never rejects) with status or error. */
export function postJson(
  rawUrl: string,
  body: string,
  headers: Record<string, string>,
  opts: { timeoutMs: number; allowPrivate: boolean },
): Promise<PostResult> {
  const started = Date.now();
  const done = (status: number | null, error: string | null): PostResult => ({
    status,
    error,
    durationMs: Date.now() - started,
  });
  const problem = webhookUrlProblem(rawUrl, opts.allowPrivate);
  if (problem) return Promise.resolve(done(null, `blocked: ${problem}`));
  const url = new URL(rawUrl);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const options: RequestOptions = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body)),
      'User-Agent': 'SpecHub-Webhook/1',
      ...headers,
    },
    lookup: guardedLookup(opts.allowPrivate),
    timeout: opts.timeoutMs,
  };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: PostResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(hard);
      resolve(r);
    };
    const req = send(url, options, (res) => {
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) res.destroy();
      });
      res.on('close', () => finish(done(res.statusCode ?? null, null)));
      res.on('error', () => finish(done(res.statusCode ?? null, null)));
    });
    // Overall deadline (socket timeout alone does not bound slow responses).
    const hard = setTimeout(() => {
      req.destroy(new Error(`timeout after ${opts.timeoutMs} ms`));
    }, opts.timeoutMs);
    req.on('timeout', () => req.destroy(new Error(`timeout after ${opts.timeoutMs} ms`)));
    req.on('error', (err: Error & { code?: string }) => {
      const msg =
        err instanceof BlockedTargetError
          ? `blocked: ${err.message}`
          : (err.code ?? err.message).slice(0, 200);
      finish(done(null, msg));
    });
    req.end(body);
  });
}

/**
 * GETs a document with the same SSRF guard as webhooks (catalog update sources, REQ-2.8):
 * resolves with the body, rejects with a short message on a blocked target, a status other
 * than 200, a body over `maxBytes`, or a timeout. Redirects are not followed.
 */
export function getDocument(
  rawUrl: string,
  opts: { timeoutMs: number; allowPrivate: boolean; maxBytes: number },
): Promise<Buffer> {
  const problem = webhookUrlProblem(rawUrl, opts.allowPrivate);
  if (problem) return Promise.reject(new Error(`blocked: ${problem}`));
  const url = new URL(rawUrl);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(hard);
      reject(new Error(msg));
    };
    const req = send(
      url,
      {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'SpecHub-CatalogUpdate/1' },
        lookup: guardedLookup(opts.allowPrivate),
        timeout: opts.timeoutMs,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          fail(`HTTP ${res.statusCode ?? '?'}`);
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > opts.maxBytes) {
            res.destroy();
            fail(`document larger than ${opts.maxBytes} bytes`);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(hard);
          resolve(Buffer.concat(chunks));
        });
        res.on('error', (err) => fail(err.message.slice(0, 200)));
      },
    );
    const hard = setTimeout(() => {
      req.destroy(new Error(`timeout after ${opts.timeoutMs} ms`));
    }, opts.timeoutMs);
    req.on('timeout', () => req.destroy(new Error(`timeout after ${opts.timeoutMs} ms`)));
    req.on('error', (err: Error & { code?: string }) => {
      fail(
        err instanceof BlockedTargetError
          ? `blocked: ${err.message}`
          : (err.code ?? err.message).slice(0, 200),
      );
    });
    req.end();
  });
}
