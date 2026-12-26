import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ find: vi.fn(), user: vi.fn(), send: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { showSplitAgreement: { findUnique: f.find }, user: { findUnique: f.user } } }));
vi.mock('@/lib/mailer', () => ({ sendGenericEmail: f.send, isEmailDeliveryConfigured: () => true }));
import { agreementCopyJobs, deliverAgreementCopy, signedAgreementText, AgreementCopyNeedsReview } from '@/lib/split-agreement-copy';

const agreement = {
  id: 'agreement1', text: 'Immutable terms 音楽', textHash: createHash('sha256').update('Immutable terms 音楽').digest('hex'), version: 'v1', guarantorName: null,
  venueSignerName: 'Venue Signer', venueSignerUserId: 'venue', artistSignerName: '演奏者', artistSignerUserId: 'artist',
  venueSignedAt: new Date('2026-12-25'), artistSignedAt: new Date('2026-12-26'), venueConsentAt: new Date('2026-12-25'), artistConsentAt: new Date('2026-12-26'), supersededAt: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  f.find.mockResolvedValue(agreement);
  f.user.mockResolvedValue({ email: 'artist@example.test', emailVerified: new Date(), emailBounced: false });
  f.send.mockResolvedValue({ mode: 'sink' });
});
describe('completed agreement delivery', () => {
  it('queues each distinct normalized recipient with a separate stable key', () => {
    const jobs = agreementCopyJobs('agreement1', 'venue@example.test', 'artist@example.test');
    expect(jobs.map(job => job.recipientEmail)).toEqual(['venue@example.test','artist@example.test','admin@ihype.org']);
    expect(new Set(jobs.map(job => job.dedupeKey)).size).toBe(3);
    expect(agreementCopyJobs('agreement1', 'SAME@example.test', 'same@example.test')).toHaveLength(2);
    expect(agreementCopyJobs('agreement1', 'ADMIN@ihype.org', 'admin@ihype.org')).toHaveLength(1);
  });
  it('sends immutable separate UTF-8 and PDF copies; retry is identical even after revision', async () => {
    const key = 'signed-agreement/agreement1/ARTIST';
    await deliverAgreementCopy('agreement1', 'artist@example.test', 'ARTIST', key);
    const sent = f.send.mock.calls[0][0];
    expect(sent.to).toBe('artist@example.test');
    expect(sent.idempotencyKey).toBe(key);
    expect(sent.agreementAuditReference).toBe('agreement/agreement1/ARTIST');
    expect(sent.attachments).toHaveLength(2);
    expect(Buffer.from(sent.attachments[1].content,'base64').toString('utf8')).toBe(signedAgreementText(agreement));
    expect(Buffer.from(sent.attachments[1].content,'base64').toString('utf8')).toContain('演奏者');
    expect(Buffer.from(sent.attachments[0].content,'base64').subarray(0,4).toString()).toBe('%PDF');
    f.find.mockResolvedValue({ ...agreement, supersededAt: new Date('2026-12-28') });
    await deliverAgreementCopy('agreement1', 'artist@example.test', 'ARTIST', key);
    expect(f.send.mock.calls[1][0]).toEqual(sent);
  });
  it('does not redirect to changed owner email or deliver to bounced/unverified signer', async () => {
    for (const user of [
      { email: 'changed@example.test', emailVerified: new Date(), emailBounced: false },
      { email: 'artist@example.test', emailVerified: null, emailBounced: false },
      { email: 'artist@example.test', emailVerified: new Date(), emailBounced: true },
    ]) {
      f.user.mockResolvedValue(user);
      await expect(deliverAgreementCopy('agreement1', 'artist@example.test', 'ARTIST', 'key')).rejects.toBeInstanceOf(AgreementCopyNeedsReview);
    }
    await expect(deliverAgreementCopy('agreement1', 'external@example.test', 'IHYPE', 'key')).rejects.toBeInstanceOf(AgreementCopyNeedsReview);
    expect(f.send).not.toHaveBeenCalled();
  });
  it('refuses a corrupted signed record before any provider request', async () => {
    f.find.mockResolvedValue({ ...agreement, text: 'tampered terms' });
    await expect(deliverAgreementCopy('agreement1', 'admin@ihype.org', 'IHYPE', 'key')).rejects.toBeInstanceOf(AgreementCopyNeedsReview);
    expect(f.send).not.toHaveBeenCalled();
  });
  it('never treats logger-only mode as provider acceptance and does not silently backfill historical signatures', async () => {
    f.send.mockResolvedValue({ mode: 'log' });
    await expect(deliverAgreementCopy('agreement1','admin@ihype.org','IHYPE','key')).rejects.toThrow('No actual email provider');
    f.send.mockClear(); f.find.mockResolvedValue({ ...agreement, venueConsentAt: null });
    await expect(deliverAgreementCopy('agreement1','admin@ihype.org','IHYPE','key')).rejects.toBeInstanceOf(AgreementCopyNeedsReview);
    expect(f.send).not.toHaveBeenCalled();
  });
});
