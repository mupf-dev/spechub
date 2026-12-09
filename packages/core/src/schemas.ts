import { z } from 'zod';

/** Input schemas shared by REST, MCP and import (ADR-3). */
export const projectKeySchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]{1,15}$/, 'Key: 2–16 characters, A–Z and 0–9, starting with a letter');

export const createProjectSchema = z.object({
  key: projectKeySchema,
  name: z.string().trim().min(1).max(200),
  description: z.string().max(20000).default(''),
});

export const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(20000).optional(),
  requiredApprovals: z.number().int().min(1).max(10).optional(),
  authorMayApprove: z.boolean().optional(),
});

export const roleSchema = z.enum(['admin', 'maintainer', 'contributor', 'reader']);

const text = z.string().max(100000);

export const criterionInputSchema = z.object({
  number: z.number().int().positive().optional(),
  text: z.string().trim().min(1, 'Acceptance criterion text is required').max(20000),
});

export const requirementInputSchema = z.object({
  number: z.number().int().positive().optional(),
  priority: z.enum(['must', 'should', 'could']),
  text: z.string().trim().min(1, 'Requirement text is required').max(20000),
  criteria: z.array(criterionInputSchema).max(100).default([]),
});

/** Strict: unknown top-level keys (e.g. criteria outside a requirement) are rejected, not dropped. */
export const specContentSchema = z.strictObject({
  context: text.default(''),
  goals: text.default(''),
  nonGoals: text.default(''),
  constraints: text.default(''),
  openQuestions: text.default(''),
  requirements: z.array(requirementInputSchema).max(500).default([]),
});

export const createSpecSchema = z.object({
  title: z.string().trim().min(1).max(300),
  owner: z.string().max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).default([]),
  content: specContentSchema.default({
    context: '',
    goals: '',
    nonGoals: '',
    constraints: '',
    openQuestions: '',
    requirements: [],
  }),
});

export const updateSpecMetaSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  owner: z.string().max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
});
