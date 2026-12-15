import { describe, expect, it } from 'vitest';
import { isProjectAdmin } from '../src/lib/project-admin';
import type { Me } from '../src/api/types';

const me = (isWorkspaceAdmin: boolean) => ({ isWorkspaceAdmin }) as Me;

describe('isProjectAdmin', () => {
  it('project admins manage the project', () => {
    expect(isProjectAdmin({ myRole: 'admin' }, me(false))).toBe(true);
  });
  it('workspace admins manage every project, also as maintainer or non-member', () => {
    expect(isProjectAdmin({ myRole: 'maintainer' }, me(true))).toBe(true);
    expect(isProjectAdmin({ myRole: null }, me(true))).toBe(true);
  });
  it('others do not', () => {
    expect(isProjectAdmin({ myRole: 'maintainer' }, me(false))).toBe(false);
    expect(isProjectAdmin({ myRole: 'contributor' }, undefined)).toBe(false);
  });
});
