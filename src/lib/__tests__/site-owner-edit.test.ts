import { describe, expect, it } from 'vitest';
import { isOwnerEditTarget, ownerEditTargets } from '../site-owner-edit';

describe('owner preview edit intents', () => {
  it('accepts only existing builder edit targets', () => {
    for (const target of ownerEditTargets) expect(isOwnerEditTarget(target)).toBe(true);
    for (const value of ['publish', 'unpublish', '/admin', 'https://example.test', '#secret', '', null, {}]) {
      expect(isOwnerEditTarget(value)).toBe(false);
    }
  });
});
