import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ find: vi.fn(), claim: vi.fn(), update: vi.fn(), deliver: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { notificationJob: { findMany: f.find, updateMany: f.claim, update: f.update } } }));
vi.mock('@/lib/notify', () => ({ notifyUser: vi.fn() }));
vi.mock('@/lib/ad-campaign-notify', () => ({ notifyAdvertiser: vi.fn() }));
vi.mock('@/lib/mailer', () => ({ sendIssuedTicketEmail: vi.fn() }));
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn() } }));
vi.mock('@/lib/split-agreement-copy', () => ({ AgreementCopyNeedsReview: class extends Error {}, deliverAgreementCopy: f.deliver }));
import { processNotificationJobs } from '@/lib/notification-jobs';
const job = { id: 'job1', type: 'SIGNED_AGREEMENT_COPY', entityId: 'agreement1', attempts: 0, dedupeKey: 'key1', recipientEmail: 'artist@example.test', recipientKind: 'ARTIST', firstAttemptAt: null };
beforeEach(() => { vi.clearAllMocks(); f.find.mockResolvedValue([job]); f.claim.mockResolvedValue({ count: 1 }); f.deliver.mockResolvedValue(undefined); });
describe('durable signed copy jobs', () => {
  it('claims once, stores first attempt and marks only accepted copy completed, scrubbing address', async () => {
    expect(await processNotificationJobs()).toMatchObject({ completed: 1, failed: 0 });
    expect(f.claim).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ firstAttemptAt: expect.any(Date) }) }));
    expect(f.deliver).toHaveBeenCalledWith('agreement1','artist@example.test','ARTIST','key1');
    expect(f.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED', recipientEmail: null }) }));
  });
  it('retries transient failures without changing idempotency or claiming a duplicate lock', async () => {
    f.deliver.mockRejectedValueOnce(new Error('network timeout'));
    expect(await processNotificationJobs()).toMatchObject({ completed: 0, failed: 1 });
    expect(f.update.mock.calls[0][0].data).toMatchObject({ status: 'PENDING', nextAttemptAt: expect.any(Date) });
    expect(f.update.mock.calls[0][0].data).not.toHaveProperty('recipientEmail');
    f.claim.mockResolvedValueOnce({ count: 0 });
    f.deliver.mockClear();
    await processNotificationJobs();
    expect(f.deliver).not.toHaveBeenCalled();
  });
  it('requires review rather than risking duplicate provider acceptance past idempotency window', async () => {
    f.find.mockResolvedValue([{ ...job, attempts: 1, firstAttemptAt: new Date(Date.now()-24*3600_000) }]);
    expect(await processNotificationJobs()).toMatchObject({ completed: 0, failed: 1 });
    expect(f.deliver).not.toHaveBeenCalled();
    expect(f.update.mock.calls[0][0].data).toMatchObject({ status: 'FAILED', recipientEmail: null });
  });
});
