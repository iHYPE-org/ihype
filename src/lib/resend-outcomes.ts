// Webhook events are observations, not unique messages or a final delivery state.
export const EMAIL_OUTCOMES = [
  'delivered', 'delayed', 'transient', 'permanent', 'unknownBounce',
  'complained', 'failed', 'suppressed',
] as const;
export type EmailOutcome = typeof EMAIL_OUTCOMES[number];

export function classifyEmailOutcome(type: unknown, bounceType: unknown): EmailOutcome | null {
  switch (type) {
    case 'email.delivered': return 'delivered';
    case 'email.delivery_delayed': return 'delayed';
    case 'email.complained': return 'complained';
    case 'email.failed': return 'failed';
    case 'email.suppressed': return 'suppressed';
    case 'email.bounced': {
      const bounce = typeof bounceType === 'string' ? bounceType.trim().toLowerCase() : '';
      return bounce === 'transient' ? 'transient' : bounce === 'permanent' ? 'permanent' : 'unknownBounce';
    }
    default: return null;
  }
}

export function emailReceiptDay(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
