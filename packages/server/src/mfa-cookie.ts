import { CHALLENGE_MINUTES, type Config, type SecondFactorStep } from '@spechub/core';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';

/**
 * The pending second sign-in step (REQ-1.33): after the password the browser holds only this
 * httpOnly cookie (random token, stored hashed), not a session.
 */
export const MFA_COOKIE = 'spechub_mfa';

export const secondFactorStepView = z
  .object({
    next: z
      .enum(['verify', 'enrol'])
      .describe(
        'verify: confirm with a second factor; enrol: the workspace requires one, set it up',
      ),
    methods: z.array(z.enum(['totp', 'passkey', 'recovery'])),
    expiresAt: z.string(),
  })
  .describe('Password accepted; the sign-in continues with the second factor (no session yet)');

const cookieOptions = (config: Config) => ({
  path: '/auth',
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: config.PUBLIC_URL.startsWith('https:'),
});

/** 202 with the next step; the challenge token goes into the httpOnly cookie only. */
export function sendSecondFactorStep(
  reply: FastifyReply,
  config: Config,
  step: SecondFactorStep,
): FastifyReply {
  reply.setCookie(MFA_COOKIE, step.token, {
    ...cookieOptions(config),
    maxAge: CHALLENGE_MINUTES * 60,
  });
  reply.header('Cache-Control', 'no-store');
  return reply
    .code(202)
    .send({ next: step.next, methods: step.methods, expiresAt: step.expiresAt });
}

export function clearMfaCookie(reply: FastifyReply, config: Config): void {
  reply.clearCookie(MFA_COOKIE, cookieOptions(config));
}
