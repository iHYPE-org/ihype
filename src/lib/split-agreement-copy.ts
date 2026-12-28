/**
 * The signed copy of a Show Revenue Split Agreement: the text both parties
 * signed plus the signature block, as a PDF, and the email that carries it to
 * both parties at acceptance (Split Agreement 11.1, 11.8).
 */
import { db } from '@/lib/db';
import { escapeHtml } from '@/lib/html-escape';
import { ADMIN_ALERT_ADDRESS } from '@/lib/env';
import { isEmailDeliveryConfigured, sendGenericEmail } from '@/lib/mailer';
import { hashAgreementText, signatureBlock } from '@/lib/split-agreement';
import { bytesToBase64, renderTextPdf } from '@/lib/text-pdf';

export type AgreementRecord = {
  id: string;
  text: string;
  textHash: string;
  version: string;
  guarantorName: string | null;
  venueSignerName: string;
  venueSignedAt: Date;
  venueConsentAt?: Date | null;
  artistSignerName: string;
  artistSignedAt: Date;
  artistConsentAt?: Date | null;
  supersededAt: Date | null;
};

export function signedAgreementText(record: AgreementRecord): string {
  const superseded = record.supersededAt
    ? `\n\nSUPERSEDED on ${record.supersededAt.toISOString().slice(0, 10)} by a revised Lineup Offer (Section 4.5).`
    : '';
  const consent = record.venueConsentAt && record.artistConsentAt ? `\nElectronic signature consent recorded: venue ${record.venueConsentAt.toISOString()}; artist ${record.artistConsentAt.toISOString()}.` : '';
  return `${record.text}\n${signatureBlock({
    venueSignerName: record.venueSignerName,
    venueSignedAt: record.venueSignedAt,
    artistSignerName: record.artistSignerName,
    artistSignedAt: record.artistSignedAt,
    hash: record.textHash,
    version: record.version,
    guarantorName: record.guarantorName,
  })}${consent}${superseded}`;
}

export function agreementPdf(record: AgreementRecord): Uint8Array {
  return renderTextPdf(signedAgreementText(record), 'iHYPE Show Revenue Split Agreement');
}

export function agreementFilename(showSlug: string, artistName: string): string {
  const safe = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'show';
  return `split-agreement-${safe(showSlug)}-${safe(artistName)}.pdf`;
}

export type VerifiedSigner = { email: string | null; emailVerified: Date | null; emailBounced?: boolean };
export function verifiedAgreementAddress(signer: VerifiedSigner | null) {
  const email = signer?.email?.trim().toLowerCase();
  return signer?.emailVerified && email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/** Called inside the signature transaction. The official mailbox is independent
 * of the client or mutable venue/profile contact settings. */
export function agreementCopyJobs(agreementId: string, venueEmail: string, artistEmail: string) {
  const recipients = new Map<string, string>([
    [venueEmail.toLowerCase(), 'VENUE'], [artistEmail.toLowerCase(), 'ARTIST'], [ADMIN_ALERT_ADDRESS.toLowerCase(), 'IHYPE'],
  ]);
  return [...recipients].map(([recipientEmail, recipientKind]) => ({
    type: 'SIGNED_AGREEMENT_COPY', entityId: agreementId, recipientEmail, recipientKind,
    dedupeKey: `signed-agreement/${agreementId}/${recipientKind}`,
  }));
}
export class AgreementCopyNeedsReview extends Error {}

/** Stable original PDF and one recipient per provider call. A revision never
 * changes a previously queued message's idempotency payload. */
export async function deliverAgreementCopy(agreementId: string, recipientEmail: string | null, recipientKind: string | null, dedupeKey: string) {
  const agreement = await db.showSplitAgreement.findUnique({
    where: { id: agreementId },
    select: {
      id: true, text: true, textHash: true, version: true, guarantorName: true, venueSignerName: true,
      venueSignedAt: true, venueConsentAt: true, artistSignerName: true, artistSignedAt: true, artistConsentAt: true,
      venueSignerUserId: true, artistSignerUserId: true, supersededAt: true,
    },
  });
  if (!agreement || !recipientEmail || !recipientKind) throw new AgreementCopyNeedsReview('Agreement copy unavailable; review required.');
  if (recipientKind === 'IHYPE') {
    if (recipientEmail !== ADMIN_ALERT_ADDRESS.toLowerCase()) throw new AgreementCopyNeedsReview('Official recipient mismatch.');
  } else {
    const signerId = recipientKind === 'VENUE' ? agreement.venueSignerUserId : recipientKind === 'ARTIST' ? agreement.artistSignerUserId : null;
    const signer = signerId ? await db.user.findUnique({ where: { id: signerId }, select: { email: true, emailVerified: true, emailBounced: true } }) : null;
    if (!signer || signer.emailBounced || verifiedAgreementAddress(signer) !== recipientEmail) throw new AgreementCopyNeedsReview('Verified signer contact unavailable; review required.');
  }
  if (!agreement.venueConsentAt || !agreement.artistConsentAt) throw new AgreementCopyNeedsReview('Explicit signature consent not recorded.');
  if (await hashAgreementText(agreement.text) !== agreement.textHash) throw new AgreementCopyNeedsReview('Signed terms failed integrity verification.');
  const original = { ...agreement, supersededAt: null };
  const pdf = agreementPdf(original);
  const utf8 = new TextEncoder().encode(signedAgreementText(original));
  if (pdf.byteLength + utf8.byteLength > 2 * 1024 * 1024) throw new AgreementCopyNeedsReview('Agreement attachments exceed safe mail size; download available.');
  if (!isEmailDeliveryConfigured()) throw new Error('Agreement email provider unavailable.');
  const result = await sendGenericEmail({
    to: recipientEmail,
    subject: 'Completed iHYPE venue and artist agreement',
    text: 'Both parties have electronically signed the agreement. The UTF-8 text attachment is the exact signed record; the PDF is a reading copy and may not display every character. Keep both for your records. SHA-256 of the signed terms: ' + agreement.textHash,
    html: '<p>Both parties have electronically signed the agreement. The UTF-8 text attachment is the exact signed record; the PDF is a reading copy and may not display every character. Keep both for your records.</p><p>SHA-256 of the signed terms: ' + escapeHtml(agreement.textHash) + '</p>',
    deliveryType: 'split_agreement_signed', idempotencyKey: dedupeKey, agreementAuditReference: `agreement/${agreementId}/${recipientKind}`,
    attachments: [{ filename: `split-agreement-${agreement.id}.pdf`, content: bytesToBase64(pdf) }, { filename: `split-agreement-${agreement.id}.txt`, content: bytesToBase64(utf8) }],
  });
  if (result.mode !== 'resend' && result.mode !== 'sink') throw new Error('No actual email provider accepted the copy.');
}
