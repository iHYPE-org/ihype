import { describe, expect, it } from 'vitest';
import { hypeReferralUrl } from '@/lib/share-hype-link';
describe('HYPE referral environment', () => {
  it('keeps isolated staging invites on staging', () => {
    expect(hypeReferralUrl('0xabc', 'https://staging.ihype.org')).toBe('https://staging.ihype.org/h/0xabc');
    expect(hypeReferralUrl('0xabc', 'https://staging.ihype.org/')).toBe('https://staging.ihype.org/h/0xabc');
  });
  it('keeps the canonical production origin and never uses untrusted alternate hosts', () => {
    expect(hypeReferralUrl('0xabc', 'https://ihype.org')).toBe('https://ihype.org/h/0xabc');
    expect(hypeReferralUrl('0xabc', 'https://example.invalid')).toBe('https://ihype.org/h/0xabc');
  });
});
