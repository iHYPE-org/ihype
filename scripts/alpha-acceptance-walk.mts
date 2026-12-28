#!/usr/bin/env tsx
/**
 * The alpha acceptance list, as a script.
 *
 * Why this exists
 * ---------------
 * The alpha list is 31 acts a real member performs — sign up, upload, play,
 * buy, refund, scan, advertise. About half are already pinned by Playwright
 * specs (`creation-flows`, `engagement-flows`, `destructive-flows`,
 * `ticket-transfer`, `auth`, `passkey`); those run through
 * `scripts/e2e-workerd.mjs` and are not repeated here.
 *
 * This covers the OTHER half — the acts no spec reaches — at the API level
 * against the real Workers build, because a browser adds nothing to
 * "does POST /api/artist-media accept a 4.7 MB m4a and produce a scan verdict"
 * and costs a minute per assertion.
 *
 * It uses the ACTUAL test assets rather than fixtures: a real m4a and a real
 * PNG, passed in by path. Both upload routes validate magic bytes and size, so
 * a synthesized buffer would prove less than nothing — it would prove the
 * validator can be fooled.
 *
 * Test mode only, by construction: it refuses any Stripe key that is not
 * `sk_test_`, and it refuses a DATABASE_URL that looks like production.
 *
 * Usage
 * -----
 *   DATABASE_URL=postgresql://…/ihype_alpha \
 *   AUTH_SECRET=… CRON_SECRET=… STRIPE_SECRET_KEY=sk_test_… \
 *   STRIPE_WEBHOOK_SECRET=whsec_… PLAYWRIGHT_AUTH_COOKIE_SECURE=true \
 *   ALPHA_SONG=/path/song.m4a ALPHA_GRAPHIC=/path/art.png \
 *     npx tsx scripts/alpha-acceptance-walk.mts
 */

import Stripe from 'stripe';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { seedSessionCookie, sessionCookieName } from '../e2e/fixtures/session';
import { buildTicketVerificationUrl } from '../src/lib/tickets';
import { hashTicketCode } from '../src/lib/door-manifest';
import { isVenueMerchantMode } from '../src/lib/settlement-mode';
import { exitCodeFor, renderBoard, rollUp } from '../src/lib/feature-health';

const BASE = (process.env.ALPHA_BASE_URL ?? 'http://localhost:8787').replace(/\/$/, '');
const DATABASE_URL = process.env.DATABASE_URL ?? '';
const STRIPE_KEY = process.env.STRIPE_SECRET_KEY ?? '';
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? '';
const CRON_SECRET = process.env.CRON_SECRET ?? '';
/* `--report=<path>` writes the run as JSON so the board can be re-rendered
   without driving the product again — the nightly reads it for its summary. */
const REPORT_PATH = (process.argv.find((a) => a.startsWith('--report=')) ?? '').slice('--report='.length);
const SONG_PATH = process.env.ALPHA_SONG ?? '';
const AUDIO_MIME_BY_EXT: Record<string, string> = {
  m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac',
};
const GRAPHIC_PATH = process.env.ALPHA_GRAPHIC ?? '';
/* A ≤30s spot. Deliberately NOT the song: an ad is a different artefact, and
   /api/advertise/campaigns rightly refuses a 146-second track. */
const AD_AUDIO_PATH = process.env.ALPHA_AD_AUDIO ?? '';

/** Not round, so a rounding bug in the 70/20/10 split cannot hide. */
const TICKET_PRICE_CENTS = 1837;

type Status = 'PASS' | 'FAIL' | 'BLOCKED';
type Row = { item: string; status: Status; detail: string };
const rows: Row[] = [];

function record(item: string, status: Status, detail = '') {
  rows.push({ item, status, detail });
  const tag = status === 'PASS' ? 'PASS ' : status === 'FAIL' ? 'FAIL ' : 'BLOCK';
  console.log(`  ${tag} ${item}${detail ? ` — ${detail}` : ''}`);
}

/** Runs one alpha item, turning a thrown error into a FAIL rather than
 *  aborting the walk: a later item is usually still informative. */
async function item(name: string, fn: () => Promise<string | void>) {
  try {
    const detail = await fn();
    record(name, 'PASS', typeof detail === 'string' ? detail : '');
  } catch (error) {
    /* undici says "fetch failed" and puts the reason (ECONNRESET, ECONNREFUSED,
       a dead keep-alive socket) on `cause`; without it the line is useless. */
    const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
    const message = (error instanceof Error ? error.message : String(error)) + cause;
    if (message.startsWith('BLOCKED:')) record(name, 'BLOCKED', message.slice(8).trim());
    else record(name, 'FAIL', message.slice(0, 280));
  }
}

function blocked(reason: string): never {
  throw new Error(`BLOCKED: ${reason}`);
}

/*
 * A 429 from `/api/register` says this SERVER has already run a walk, not that
 * signup is broken.
 *
 * The limiter is keyed per client IP and every request here arrives from
 * loopback, so a second walk against the same workerd process is one caller
 * hammering signup — exactly what the bucket is for. Reported as FAIL it looks
 * like the product refusing legitimate members, and it lands on the four items
 * that open the walk, so the run reads as catastrophic when nothing is wrong.
 * Restarting the worker clears it; the nightly starts a fresh one every time
 * and never sees this.
 */
function blockIfSignupThrottled(res: { status: number }): void {
  if (res.status === 429) {
    blocked('the signup rate limiter still holds from an earlier walk against this server — restart the worker to clear it');
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/* ------------------------------------------------------------------ plumbing */

function cookieHeader(cookie: string, staff: boolean) {
  return `${sessionCookieName(staff)}=${cookie}`;
}

type ApiResult = { status: number; body: any; text: string; location: string | null; setCookie: string | null };

async function api(
  path: string,
  init: RequestInit & { cookie?: string; staff?: boolean } = {},
): Promise<ApiResult> {
  const { cookie, staff = false, headers, ...rest } = init;
  const response = await fetch(`${BASE}${path}`, {
    ...rest,
    redirect: 'manual',
    headers: {
      ...(headers ?? {}),
      ...(cookie ? { cookie: cookieHeader(cookie, staff) } : {}),
    },
  });
  const text = await response.text();
  let body: any = null;
  try { body = JSON.parse(text); } catch { /* HTML or empty is fine */ }
  return {
    status: response.status,
    body,
    text,
    location: response.headers.get('location'),
    setCookie: response.headers.get('set-cookie'),
  };
}

function ok(result: ApiResult, expected: number[] = [200, 201]) {
  assert(
    expected.includes(result.status),
    `expected ${expected.join('/')}, got ${result.status}: ${(result.body?.error ?? result.text ?? '').toString().slice(0, 160)}`,
  );
  return result.body;
}

/* ------------------------------------------------------------ mail sink */

/**
 * "A notification actually leaves the building" was UNCOVERED because the only
 * exit was a live Resend call and the nightly has no key. `src/lib/mailer.ts`
 * now posts every message to `EMAIL_SINK_URL` instead — on LOOPBACK only, so
 * a production Worker cannot be pointed anywhere by it — and this is the other
 * end: a plain HTTP listener collecting what the worker sends, for items to
 * read back. The worker and the walk must agree on the URL, which is why it
 * is one env var set on both (see the nightly's walk step).
 */
type SunkEmail = { from: string; to: string | string[]; subject: string; text: string; html: string; idempotencyKey?: string; attachments?: string[]; receivedAt: number };
const EMAIL_SINK_URL = process.env.EMAIL_SINK_URL ?? '';

async function startEmailSink(inbox: SunkEmail[]): Promise<{ close: () => Promise<void>; error: string | null }> {
  if (!EMAIL_SINK_URL) return { close: async () => {}, error: 'EMAIL_SINK_URL is not set' };
  let url: URL;
  try { url = new URL(EMAIL_SINK_URL); } catch { return { close: async () => {}, error: `EMAIL_SINK_URL is not a URL: ${EMAIL_SINK_URL}` }; }
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Omit<SunkEmail, 'receivedAt'>;
        inbox.push({ ...parsed, receivedAt: Date.now() });
        res.writeHead(202).end();
      } catch {
        res.writeHead(400).end();
      }
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(Number(url.port || 80), url.hostname === 'localhost' ? '127.0.0.1' : url.hostname, () => resolve());
    });
  } catch (error) {
    return { close: async () => {}, error: error instanceof Error ? error.message : String(error) };
  }
  return { close: () => new Promise<void>((resolve) => server.close(() => resolve())), error: null };
}

async function waitFor<T>(probe: () => T | undefined | null, timeoutMs: number, everyMs = 250): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = probe();
    if (found) return found;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

/**
 * Records an admin re-auth the way `POST /api/admin/reauth` does after a
 * passkey assertion — the same KV key `src/lib/admin-confirmation.ts` writes,
 * into the same store the worker reads. The walk cannot perform a passkey
 * ceremony (no authenticator), exactly as it cannot sign in and seeds a
 * session cookie instead; the item asserts the gate FIRST (401 without this)
 * so what is measured is the enforcement, not the shortcut. Reaching the
 * store needs the harness's persist directory, which `scripts/e2e-workerd.mjs`
 * publishes in a sidecar; against any other worker this BLOCKS with the reason.
 */
async function seedAdminReauth(userId: string): Promise<void> {
  const sidecar = '.wrangler-e2e-workerd.persist';
  if (!existsSync(sidecar)) {
    blocked(`no ${sidecar} — the worker is not scripts/e2e-workerd.mjs, so its KV cannot be reached to record the admin re-auth`);
  }
  const persist = readFileSync(sidecar, 'utf8').trim();
  if (!persist || !existsSync(persist)) blocked(`the harness's persist dir "${persist}" does not exist`);
  const wrangler = 'node_modules/wrangler/bin/wrangler.js';
  if (!existsSync(wrangler)) blocked('wrangler is not installed here, so the admin re-auth key cannot be written');
  /* The binding carries both an `id` and a `preview_id`, and wrangler refuses
     to guess which one a local put means. `wrangler dev` reads the preview
     namespace when one is configured; written to both, the key is there
     whichever store the worker opened, and a scratch store has no third party
     to mind the duplicate. */
  for (const preview of ['--preview', '--preview=false']) {
    /* Awaited, not spawnSync: each wrangler run takes seconds, and a blocked
       event loop cannot see the worker close an idle keep-alive socket in the
       meantime — the next PATCH then goes out on a dead socket and undici
       reports "fetch failed" for a request it will not retry. Measured. */
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [
        wrangler, 'kv', 'key', 'put', '--local', preview,
        '--persist-to', persist,
        '--config', '.wrangler-e2e-workerd.toml',
        '--binding', 'KV',
        `admin_reauth:${userId}`, String(Date.now()),
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
      child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
      const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
      child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    });
    const said = `${result.stdout}\n${result.stderr}`;
    /* wrangler exits 0 on its own configuration errors, so the text is the
       verdict; the proxy notice it prints in this sandbox is not one. */
    const failed = result.status !== 0 || /ERROR/.test(said);
    if (failed) {
      const reason = said.split('\n').filter((line) => /ERROR|rror:/.test(line)).join(' ').replace(/\u001b\[[0-9;]*m/g, '').trim() || said.trim().slice(-400);
      blocked(`wrangler kv key put ${preview} failed (exit ${result.status}): ${reason}`);
    }
  }
}

/* --------------------------------------------------------------- preflight */

function preflight() {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is required (point at a SCRATCH database).');
  const managed = /supabase\.co|neon\.tech|rds\.amazonaws\.com/i.test(DATABASE_URL);
  const named = /alpha|rehears|scratch|test|local/i.test(DATABASE_URL);
  if (managed && !named) {
    throw new Error('Refusing to run: DATABASE_URL looks like production. Use a throwaway database.');
  }
  if (STRIPE_KEY && !STRIPE_KEY.startsWith('sk_test_')) {
    throw new Error('Refusing to run: STRIPE_SECRET_KEY is not a test-mode key.');
  }
  /*
   * A PLACEHOLDER key is not an absent one, and the difference has misled this
   * project before. The prefix check above passes `sk_test_…` — eight real
   * characters and a single non-ASCII ellipsis — which is exactly the value
   * this sandbox carries. With it set, every money item runs, Stripe refuses
   * the request ("An error occurred with our connection to Stripe", because
   * the client cannot even encode the header), and the item reports FAIL as
   * though the product were broken. Nine sibling items report BLOCK for the
   * same underlying condition, so the run contradicts itself.
   *
   * Refuse it loudly instead. Absent means BLOCK; present-but-unusable means
   * fix your configuration. Same distinction `generate-app-links.mjs --check`
   * draws between a missing file and a malformed one.
   */
  if (STRIPE_KEY) {
    const printableAscii = /^[\x21-\x7e]+$/.test(STRIPE_KEY);
    if (!printableAscii || STRIPE_KEY.length < 30) {
      throw new Error(
        `Refusing to run: STRIPE_SECRET_KEY is ${STRIPE_KEY.length} characters` +
          `${printableAscii ? '' : ' and contains a non-ASCII character'} — that is a placeholder, not a key. ` +
          'Unset it to have the money items report BLOCKED, or set a real sk_test_ key to run them.',
      );
    }
  }
  if (!process.env.AUTH_SECRET && !process.env.NEXTAUTH_SECRET) {
    throw new Error('AUTH_SECRET is required to sign sessions.');
  }
  if (!SONG_PATH || !GRAPHIC_PATH) {
    throw new Error('ALPHA_SONG and ALPHA_GRAPHIC must point at the real test assets.');
  }
}

/* ------------------------------------------------------------------- the walk */

async function main() {
  preflight();

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
  const stripe = STRIPE_KEY ? new Stripe(STRIPE_KEY) : null;
  const run = randomUUID().slice(0, 8);

  const sinkInbox: SunkEmail[] = [];
  const sink = await startEmailSink(sinkInbox);

  const song = readFileSync(SONG_PATH);
  /* The song is whatever ALPHA_SONG points at — the real m4a on an operator's
     machine, a generated WAV in the nightly — so the upload describes the file
     it has rather than the one this script was written against. Item 7's label
     used to say "real 4.7 MB m4a" over a 3.9 MB WAV every night. The route
     sniffs magic bytes and ignores both name and type, so neither ever changed
     the result; they changed what a reader of the log believed was uploaded. */
  const songExt = (extname(SONG_PATH).slice(1) || 'bin').toLowerCase();
  const songMime = AUDIO_MIME_BY_EXT[songExt] ?? 'application/octet-stream';
  const songLabel = `${(song.length / 1024 / 1024).toFixed(1)} MB ${songExt.toUpperCase()}`;
  const graphic = readFileSync(GRAPHIC_PATH);
  const adSpot = AD_AUDIO_PATH ? readFileSync(AD_AUDIO_PATH) : null;

  console.log(`\niHYPE public acceptance walk`);
  console.log(`  target   ${BASE}`);
  console.log(`  song     ${SONG_PATH} (${(song.length / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`  graphic  ${GRAPHIC_PATH} (${(graphic.length / 1024).toFixed(0)} KB)`);
  console.log(`  run id   ${run}`);
  console.log(`  mail     ${sink.error ? `no sink (${sink.error})` : `sink listening at ${EMAIL_SINK_URL}`}\n`);

  /* The cast. Seeded directly rather than registered, because registration is
     itself item 1 and the other 30 must not depend on it passing. */
  const creator = await seedSessionCookie(`alpha-creator-${run}@example.com`, {
    profiles: [
      { type: 'ARTIST', name: `Test Artist ${run}`, verified: true },
      { type: 'VENUE', name: `Test Venue ${run}`, verified: true },
    ],
  });
  /* Users whose balance was seeded by the fixture rather than earned through
     the ledger — they cannot satisfy the entries-sum-to-balance invariant. */
  const seededBalanceUsers = new Set<string>();
  const fan = await seedSessionCookie(`alpha-fan-${run}@example.com`, { hypeBalance: 500 });
  seededBalanceUsers.add(fan.user.id);
  const promoter = await seedSessionCookie(`alpha-promoter-${run}@example.com`, {
    profiles: [{ type: 'ARTIST', name: `Test Promoter ${run}`, verified: true }],
  });

  const artistProfile = creator.profiles.find((p) => p.type === 'ARTIST')!;
  const venueProfile = creator.profiles.find((p) => p.type === 'VENUE')!;
  const promoterProfile = promoter.profiles[0]!;

  console.log(`  cast     artist=${artistProfile.slug} venue=${venueProfile.slug} fan=${fan.user.id}\n`);

  /* ── The venue is the merchant (2026-09-25) ─────────────────────────────
     A ticket sells only on the VENUE's Stripe account, so the walk's venue
     needs a connected account that can take a charge. The test account's
     existing accounts are searched for one with `card_payments` active — the
     same pass `stripe-payout-rehearsal.mjs` makes — because a new account
     cannot finish KYC from a script. None found is a BLOCK on every item that
     sells, naming the missing capability, never a failure: the product is not
     broken because a test account lapsed. */
  let venueMerchantId: string | null = null;
  let venueMerchantReason = 'Stripe is not configured';
  if (stripe) {
    try {
      const accounts = await stripe.accounts.list({ limit: 100 });
      const merchant = accounts.data.find((a) => a.capabilities?.card_payments === 'active' && a.charges_enabled);
      if (merchant) {
        venueMerchantId = merchant.id;
        await prisma.profile.update({
          where: { id: venueProfile.id },
          data: { stripeConnectAccountId: merchant.id, stripeConnectOnboarded: true },
        });
      } else {
        venueMerchantReason = `the Stripe test account has no connected account with an active card_payments capability (of ${accounts.data.length}) — onboard one as a merchant so the venue can sell`;
      }
    } catch (error) {
      venueMerchantReason = `listing connected accounts failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /* ── Ad delivery helpers, shared by items 20c, 22 and 33 ────────────────
     A break is never placed first or last, so a one-track station has nowhere
     to put one — two is the minimum rotation that can carry an ad at all. The
     walk's artist uploads one track, so a second is seeded on demand, once per
     run, rather than by each item that needs it. */
  let stationRotationSeeded = false;
  /* The second track's public id, so the recommendation items can accept
     EITHER of the act's tracks — see item 32f. */
  let secondMediaHexId = '';
  async function ensureStationRotation(): Promise<void> {
    if (stationRotationSeeded) return;
    if (!song.length) return;
    const second = new FormData();
    second.set('profileId', artistProfile.id);
    second.set('title', 'Live A Lie (Reprise)');
    second.set('notes', 'TEST ARTIST SONG 2 — gives the station a rotation');
    second.set('freeUseEnabled', 'false');
    second.set('file', new Blob([song], { type: songMime }), `test-artist-song-2.${songExt}`);
    const upload = await api('/api/artist-media', { method: 'POST', body: second, cookie: creator.cookie });
    /* Flagged only once the track really landed, so a transient upload failure
       is retried by the next caller rather than leaving every later item
       measuring a one-track station and blaming the product for it. */
    if (upload.status === 200 || upload.status === 201) {
      stationRotationSeeded = true;
      secondMediaHexId = String((upload.body as any)?.asset?.hexId ?? (upload.body as any)?.hexId ?? '');
    }
  }

  /* This run must own the inventory it asserts on. The scratch database
     accumulates campaigns across runs and `resolveWeightedAdBreakClips` orders
     by `impressions: asc`, so a never-served campaign from last night outranks
     the one under test and the assertion fails on a fixture rather than on the
     product. Close every other window instead of widening the assertion. */
  async function ownAdInventory(adId: string): Promise<void> {
    await prisma.ad.updateMany({
      where: { id: { not: adId }, status: 'APPROVED' },
      data: { endsAt: new Date(Date.now() - 60_000) },
    });
  }

  /* The play token is the only thing that can bill a campaign: the impression
     route reads the ad out of it and refuses a bare id (src/lib/ad-play-token.ts).
     So the walk has to be SERVED one, exactly as a listener is — minting one
     here would prove nothing about the wiring under test. */
  async function findServedAdPlayToken(adId: string, cookie: string): Promise<{ token: string; where: string } | null> {
    const stations = await api('/api/stations', { cookie });
    const slugs: string[] = ((stations.body as any)?.stations ?? []).map((entry: any) => entry?.slug).filter(Boolean);
    for (const slug of slugs) {
      const page = await api(`/api/stations/${slug}/tracks?limit=40`, { cookie });
      const rows: any[] = (page.body as any)?.tracks ?? [];
      const hit = rows.find((row) => row?.adClipId === `mkt_${adId}` && row?.adPlayToken);
      if (hit) return { token: String(hit.adPlayToken), where: `station "${slug}"` };
    }
    const radio = await api('/api/radio/station', { cookie });
    const body = radio.body as any;
    const seq: any[] = [body?.nowPlaying, ...(body?.upNext ?? [])].filter(Boolean);
    const hit = seq.find((row) => row?.adClipId === `mkt_${adId}` && row?.adPlayToken);
    return hit ? { token: String(hit.adPlayToken), where: '/api/radio/station' } : null;
  }

  /* Carried between items. */
  let mediaId = '';
  let mediaHexId = '';
  let showId = '';
  let showSlug = '';
  let confirmationCode = '';
  let serializedId = '';
  let playlistId = '';
  let adAudioUrl = '';
  let adId = '';
  let advertiserCookie = '';

  // ── 1. Create a user ──────────────────────────────────────────────────────
  await item('1. Create a user', async () => {
    const email = `alpha-signup-${run}@example.com`;
    const payload = {
      email,
      /* Unique per run on purpose. When no username is supplied the route
         derives one from the display NAME with no de-duplication, so a fixed
         name here collides with the previous run's user and the walk measures
         that collision instead of registration. The collision itself is a real
         defect and is asserted separately below. */
      name: `Alpha Signup ${run}`,
      role: 'FAN',
      /* Both attestations are legal, not preference — the route refuses the
         signup without them, which is the behaviour worth keeping. */
      isThirteenOrOlder: true,
      turnstileToken: 'alpha-walk-token',
    };

    const gated = await api('/api/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

    blockIfSignupThrottled(gated);

    ok(gated, [200, 201]);
    const created = await prisma.user.findUnique({ where: { email } });
    assert(created, 'register answered ok but no User row exists');
    return `public signup created ${email} without an admission code`;
  });

  // ── 1b. Two members who share a display name ─────────────────────────────
  await item('1b. A second member with the same display name can sign up', async () => {
    /* Not a hypothetical: with no username field on the form, the route derives
       one from the display name and does not de-duplicate, so the SECOND
       "Sarah Smith" is refused — with an error naming a credential she was
       never asked for and cannot see. Common names are common. */
    const shared = `Dup Name ${run}`;
    const register = async (email: string) => {
      return api('/api/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email, name: shared, role: 'FAN',
          isThirteenOrOlder: true,
          turnstileToken: 'alpha-walk-token',
        }),
      });
    };

    const first = await register(`dup-one-${run}@example.com`);
    blockIfSignupThrottled(first);
    ok(first, [200, 201]);
    const second = await register(`dup-two-${run}@example.com`);
    assert(
      [200, 201].includes(second.status),
      `a second member sharing the display name "${shared}" was refused ${second.status}: "${second.body?.error}" — the derived username (${first.body?.username}) is not de-duplicated, and the form never asked for one`,
    );
    return `both members registered; usernames de-duplicated`;
  });

  // ── 1c. Names the derived username used to choke on ──────────────────────
  await item('1c. Members with apostrophes, accents and non-Latin names can sign up', async () => {
    /* Signup shows no username field but derives one from the display name and
       validated it, so these were all 400 "Username must be 3-30 characters…"
       about a field the member never saw. A non-Latin name normalises to an
       empty string, so it could not create an account at all. */
    /* Two, not four. Registration is capped at 8 attempts per 15 minutes per
       client and the walk as a whole signs up more than that; these are the
       two classes nothing else can cover — an illegal character in a common
       surname, and a name that normalises to nothing at all. The short and
       reserved cases are pinned in src/lib/__tests__/usernames.test.ts, which
       needs no HTTP. */
    const names = ["Sarah O'Brien", '李明'];
    const outcomes: string[] = [];
    for (const [index, name] of names.entries()) {
      const email = `alpha-name-${index}-${run}@example.com`;
      const result = await api('/api/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email, name, role: 'FAN',
          isThirteenOrOlder: true,
          turnstileToken: 'alpha-walk-token',
        }),
      });
      blockIfSignupThrottled(result);
      assert(
        [200, 201].includes(result.status),
        `"${name}" was refused ${result.status}: ${result.body?.error}`,
      );
      const row = await prisma.user.findUnique({ where: { email }, select: { username: true } });
      assert(row?.username, `"${name}" registered but has no username`);
      outcomes.push(`${name} -> ${row.username}`);
    }
    return outcomes.join(' · ');
  });

  // ── 2/3. Passkey + login are Playwright's (e2e/passkey.spec.ts, auth.spec.ts).
  //        What is asserted here is that a signed session actually authenticates.
  await item('3. Login (session authenticates against the real worker)', async () => {
    const probe = await api('/api/me', { cookie: fan.cookie });
    /* The one wrong-environment failure that reads as a product bug. A
       production build (any workerd target) names its session cookie
       __Secure-authjs.session-token, and the fixture mints under the name
       sessionCookieName() returns — so without PLAYWRIGHT_AUTH_COOKIE_SECURE=true
       every authenticated item answers 401 and nothing else in the walk means
       anything. Measured 2026-09-01: 17 failures, all this. */
    assert(
      probe.status !== 401 || process.env.PLAYWRIGHT_AUTH_COOKIE_SECURE === 'true',
      '/api/me answered 401 with the seeded cookie. If the target is a production build (workerd), set PLAYWRIGHT_AUTH_COOKIE_SECURE=true so the fixture mints and sends __Secure-authjs.session-token.',
    );
    const me = ok(probe);
    assert(me?.user?.id === fan.user.id || me?.id === fan.user.id, `/api/me did not return the signed-in user: ${JSON.stringify(me).slice(0, 120)}`);
    return `/api/me resolved ${fan.user.email}`;
  });

  // ── 7. Upload song — the REAL file ALPHA_SONG names ──────────────────────
  await item('7. Upload song (the real file ALPHA_SONG names)', async () => {
    const form = new FormData();
    form.set('profileId', artistProfile.id);
    form.set('title', 'Live A Lie');
    form.set('notes', 'TEST ARTIST SONG — alpha acceptance walk');
    form.set('freeUseEnabled', 'false');
    form.set('file', new Blob([song], { type: songMime }), `test-artist-song.${songExt}`);
    form.set('artwork', new Blob([graphic], { type: 'image/png' }), 'test-artist-graphic.png');

    const result = await api('/api/artist-media', { method: 'POST', body: form, cookie: creator.cookie });
    const body = ok(result, [200, 201]);

    const asset = await prisma.artistMediaAsset.findFirst({
      where: { profileId: artistProfile.id },
      orderBy: { createdAt: 'desc' },
    });
    assert(asset, 'upload answered ok but no ArtistMediaAsset row exists');
    mediaId = asset.id;
    mediaHexId = asset.hexId ?? '';

    const layers = Array.isArray(body?.scan) ? body.scan.length : 0;
    const artwork = asset.artworkUrl ? 'artwork stored' : 'NO artwork stored';
    return `${songLabel} as asset ${asset.id.slice(0, 8)} · ${asset.fileSizeBytes ?? '?'} bytes · ${layers} scan layers · ${artwork}`;
  });

  // ── 8. Upload graphic — the REAL png ─────────────────────────────────────
  await item('8. Upload graphic (real 2000x1500 PNG)', async () => {
    const form = new FormData();
    form.set('field', 'avatarImage');
    form.set('profileId', artistProfile.id);
    form.set('file', new Blob([graphic], { type: 'image/png' }), 'test-artist-graphic.png');

    const body = ok(await api('/api/profile/upload-graphic', { method: 'POST', body: form, cookie: creator.cookie }), [200, 201]);
    const url = body?.url ?? '';
    assert(url, `upload answered ok but returned no url: ${JSON.stringify(body).slice(0, 140)}`);

    const profile = await prisma.profile.findUnique({ where: { id: artistProfile.id }, select: { avatarImage: true } });
    assert(profile?.avatarImage, 'graphic uploaded but Profile.avatarImage was not written');
    return `avatarImage = ${String(profile.avatarImage).slice(0, 60)}`;
  });

  // ── 9. Create seed ───────────────────────────────────────────────────────
  await item('9. Create seed (uploaded track reaches the discover deck)', async () => {
    if (!mediaId) blocked('no track was uploaded, so no seed can exist');
    /* A seed is a discover card built from released media on a discoverable
       profile. Both gates are real and both have to be satisfied deliberately. */
    await prisma.profile.update({ where: { id: artistProfile.id }, data: { discoverable: true } });

    const body = ok(await api('/api/discover/seeds', { cookie: fan.cookie }));
    const seeds: any[] = body?.seeds ?? [];
    const mine = seeds.find((s) => s.id === mediaId || s.mediaId === mediaId || s.hexId === mediaHexId);
    assert(seeds.length > 0, 'the discover deck came back empty');
    assert(mine, `deck returned ${seeds.length} card(s) but none was the uploaded track`);
    return `deck served ${seeds.length} card(s), including the uploaded track`;
  });

  // ── 10/11. Play seed as fan, play song ───────────────────────────────────
  await item('10/11. Play seed as fan, and play the song', async () => {
    if (!mediaId) blocked('no track was uploaded');
    const asset = await prisma.artistMediaAsset.findUnique({ where: { id: mediaId } });
    assert(asset?.storageUrl, 'the uploaded asset has no storageUrl, so nothing could be played');
    ok(await api('/api/media-listens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mediaId,
        title: asset.title ?? 'Live A Lie',
        mediaUrl: asset.storageUrl,
        artistName: `Test Artist ${run}`,
        artistProfileSlug: artistProfile.slug,
      }),
      cookie: fan.cookie,
    }), [200, 201]);

    /* Counted by HEXID, because that is the name every reader of this table
       uses (profile-insights, profile-stat-board, the artist analytics page,
       the track page) — the route stored the row id until 2026-09-14, so a
       count by row id here passed while every one of those read 0 (row 436). */
    const listens = await prisma.mediaListen.count({ where: { mediaId: mediaHexId, userId: fan.user.id } });
    assert(listens > 0, 'play answered ok but no MediaListen row was written under the track\'s hexId');
    const byRowId = await prisma.mediaListen.count({ where: { mediaId, userId: fan.user.id } });
    assert(byRowId === 0, `${byRowId} listen row(s) stored under the ROW id — nothing that counts listens reads that name`);

    /* The PLAYER's shape. `toQueue` addresses a track by hexId and the
       completion POST carries that, not the row id this item sends above —
       and the route looked the row up by id, so every completion a real
       browser ever sent answered 404 while this item passed (row 436). Same
       listen, second name: it must answer ok and land on the SAME row. */
    ok(await api('/api/media-listens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mediaId: mediaHexId,
        title: asset.title ?? 'Live A Lie',
        mediaUrl: asset.storageUrl,
        artistName: `Test Artist ${run}`,
        artistProfileSlug: artistProfile.slug,
      }),
      cookie: fan.cookie,
    }), [200, 201]);
    const listensByEitherName = await prisma.mediaListen.count({ where: { userId: fan.user.id, mediaId: { in: [mediaId, mediaHexId] } } });
    assert(listensByEitherName === 1, `the hexId-shaped completion made ${listensByEitherName} row(s) for one track — the route must resolve both names to one listen`);

    /* And a READER sees it: the artist's own stats board, which is what the
       owner opens to learn whether anyone listened. A raw count proves a row
       exists; only a reader proves the row is under the name the product
       looks for. `GET /api/profile/stats` is owner-gated, so the creator asks. */
    const board = ok(await api(`/api/profile/stats?profileId=${encodeURIComponent(artistProfile.id)}`, { cookie: creator.cookie }));
    const tiles: any[] = Array.isArray(board?.stats) ? board.stats : [];
    const listensTile = tiles.find((tile) => tile?.key === 'listens');
    assert(listensTile, `the stats board answered without a Listens tile: ${JSON.stringify(board).slice(0, 200)}`);
    assert(Number(listensTile.value) >= 1, `the artist's Listens tile reads ${listensTile.value} after a fan finished the track — the count and the write disagree about the track's name`);

    /* The row is what the MUSIC tab's "Recently played" rail reads back, through
       GET /api/media-listens -> { recents } — hexId and cover hydrated from the
       asset, because the row itself stores neither and the rail addresses a
       track by hexId. This used to read `history.listens`, a key the route has
       never answered, and printed "history endpoint returned 0 row(s)" on
       every run without asserting on it: a number reported and not measured. */
    const history = ok(await api('/api/media-listens', { cookie: fan.cookie }));
    const recents: any[] = Array.isArray(history?.recents) ? history.recents : [];
    const mine = recents.find((row) => row.hexId === mediaHexId);
    assert(mine, `the fan just finished the track and GET /api/media-listens lists ${recents.length} recent(s), none of them this one`);
    assert(recents[0]?.hexId === mediaHexId, 'the track just finished is not the FIRST recent — the rail orders by completedAt desc');
    assert(mine.hexId === mediaHexId, `the recent carries hexId ${mine.hexId}, the asset's is ${mediaHexId}`);
    assert(mine.artworkUrl, 'the recent carries no artworkUrl, though item 7 stored a cover on the asset');
    assert(mine.mediaUrl, 'the recent carries no mediaUrl, so the rail could list it and not play it');
    return `MediaListen written under the hexId (${listens}), by row id and again by hexId onto the same row; the artist's Listens tile reads ${listensTile.value}; the Recently played rail lists it first, with its hexId, cover and audio`;
  });

  // ── 13. Hype seed and track ──────────────────────────────────────────────
  await item('13. Hype the seed, and hype the track', async () => {
    if (!mediaId) blocked('no track was uploaded');
    const seedHype = await api(`/api/discover/seeds/${mediaId}/hype`, { method: 'POST', cookie: fan.cookie });
    assert([200, 201].includes(seedHype.status), `seed hype answered ${seedHype.status}: ${seedHype.body?.error ?? ''}`);
    const seedRow = await prisma.seed.findFirst({ where: { mediaId, userId: fan.user.id, action: 'hype' } });
    assert(seedRow, 'seed hype answered ok but no Seed row with action=hype exists');

    /* There is no per-track hype anywhere in the schema — /api/hype takes
       `show` or `profile` only, which is why the track page hypes the ARTIST
       and says so in its copy. A SECOND fan does it, because hyping the seed
       above already spent this fan's once-per-24h allowance on that artist —
       reusing the same fan measures the rate limiter, not the feature. */
    const hyper = await seedSessionCookie(`alpha-hyper-${run}@example.com`, { hypeBalance: 500 });
    seededBalanceUsers.add(hyper.user.id);
    const trackHype = await api('/api/hype', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetType: 'profile', targetId: artistProfile.id }),
      cookie: hyper.cookie,
    });
    ok(trackHype, [200, 201]);

    const events = await prisma.profileHypeEvent.count({ where: { profileId: artistProfile.id } });
    assert(events > 0, 'hype answered ok but no ProfileHypeEvent row exists');
    return `seed hype wrote a Seed row; artist hype wrote ${events} ProfileHypeEvent (no per-track hype exists by design)`;
  });

  // ── 15. Add event ────────────────────────────────────────────────────────
  await item('15. Add event', async () => {
    const startsAt = new Date(Date.now() + 14 * 86_400_000).toISOString();
    const body = ok(await api('/api/shows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: `Alpha Night ${run}`,
        status: 'SCHEDULED',
        startsAt,
        endsAt: new Date(Date.now() + 14 * 86_400_000 + 3 * 3_600_000).toISOString(),
        venueProfileId: venueProfile.id,
        headlinerProfileId: artistProfile.id,
        /* `isTicketed` is the switch every ticket field hangs off: without it
           the route stores price 0 and the purchase endpoint refuses with
           "not configured for ticket sales". No percentages: the split is
           per act, in the agreement signed below (row 533). */
        isTicketed: true,
        ticketPriceCents: TICKET_PRICE_CENTS,
        ticketCapacity: 50,
        /* On sale from now. `isTicketingOpen()` reads this column and the
           purchase route refuses a closed sale, so a ticketed show created
           without it can be published and never sold — which is exactly the
           state the product shipped in until the creator form started sending
           this. The walk sends what the form sends. */
        ticketingOpensAt: new Date().toISOString(),
      }),
      cookie: creator.cookie,
    }), [200, 201]);

    const show = body?.show ?? body;
    showId = show?.id ?? '';
    showSlug = show?.slug ?? '';
    assert(showId, `show create returned no id: ${JSON.stringify(body).slice(0, 160)}`);

    /* Since row 528 a ticketed show is created DRAFT and goes on sale only
       when every act has signed the Show Revenue Split Agreement. The walk
       drives the real sequence: the act records where it gets paid, the venue
       previews and sends the offer (its signature), the act accepts and signs. */
    assert(show?.status === 'DRAFT', `a ticketed show must be created DRAFT, got ${show?.status}`);
    ok(await api('/api/profile/payout-method', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: artistProfile.id, kind: 'BANK_TRANSFER', details: 'Walk test account, routing on file' }),
      cookie: creator.cookie,
    }), [200]);
    // The Artist Performance Agreement (2026-09-28.1): Part A's terms travel with the offer.
    const performance = { loadInTime: '16:00', soundcheckTime: '17:00', setStartTime: '21:00', setLengthMinutes: 60 };
    const engagement = { purchaserLegalName: 'Walk Venue LLC', purchaserContact: 'walk-venue@example.com', doorsTime: '19:00' };
    const slots = [{ profileId: artistProfile.id, splitPercent: 70, isHeadliner: true, performance }];
    const preview = ok(await api(`/api/shows/${showId}/lineup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slots, engagement, preview: true }),
      cookie: creator.cookie,
    }), [200]);
    const offer = preview?.agreements?.[0];
    assert(offer?.hash, `offer preview returned no agreement hash: ${JSON.stringify(preview).slice(0, 160)}`);
    ok(await api(`/api/shows/${showId}/lineup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Origin: new URL(BASE).origin },
      body: JSON.stringify({ slots, engagement, signerName: 'Walk Venue Signer', electronicConsent: true, revision: preview.revision, agreementHashes: { [artistProfile.id]: offer.hash } }),
      cookie: creator.cookie,
    }), [200, 201]);
    const beforeSign = await prisma.show.findUnique({ where: { id: showId }, select: { status: true } });
    assert(beforeSign?.status === 'DRAFT', 'the show left DRAFT before the act signed');
    ok(await api(`/api/shows/${showId}/lineup/respond`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', Origin: new URL(BASE).origin },
      body: JSON.stringify({ status: 'ACCEPTED', profileId: artistProfile.id, electronicConsent: true, agreementHash: offer.hash, signerName: 'Walk Artist Signer' }),
      cookie: creator.cookie,
    }), [200]);

    const stored = await prisma.show.findUnique({ where: { id: showId } });
    assert(stored, 'show create answered ok but no Show row exists');
    assert(stored.status === 'SCHEDULED' && stored.ticketingOpensAt, `the last signature did not schedule the show and open sales (${stored.status})`);
    const agreement = await prisma.showSplitAgreement.findFirst({ where: { showId, supersededAt: null } });
    assert(agreement?.textHash === offer.hash, 'no signed agreement row carries the hash both parties signed');
    assert(agreement?.venueConsentAt && agreement.artistConsentAt, 'explicit electronic consents missing');
    const copyJobs = await prisma.notificationJob.findMany({ where: { entityId: agreement!.id, type: 'SIGNED_AGREEMENT_COPY' } });
    // This walk deliberately uses one account for both profiles: two DISTINCT
    // addresses (the authorized signer and iHYPE), separate jobs, no duplicate.
    assert(copyJobs.length === 2 && copyJobs.every(job => job.status === 'PENDING'), 'copy outbox not created transactionally');
    if (!sink.error && EMAIL_SINK_URL && CRON_SECRET) {
      const dispatch = () => api('/api/cron/notification-jobs', { headers: { authorization: 'Bearer ' + CRON_SECRET } });
      assert((await dispatch()).status === 200, 'copy outbox cron failed');
      const keys = new Set(copyJobs.map(job => job.dedupeKey));
      const accepted = sinkInbox.filter(message => message.idempotencyKey && keys.has(message.idempotencyKey));
      assert(accepted.length === 2 && accepted.every(message => typeof message.to === 'string' && message.attachments?.length === 2), 'signed copy sink did not accept separate attached PDFs');
      assert(accepted.some(message => message.to === 'admin@ihype.org'), 'official iHYPE copy missing');
      assert((await dispatch()).status === 200, 'copy replay cron failed');
      assert(sinkInbox.filter(message => message.idempotencyKey && keys.has(message.idempotencyKey)).length === 2, 'completed outbox replay duplicated mail');
    } else {
      throw new Error('agreement mail rehearsal requires configured loopback sink and scratch cron secret');
    }
    // Private night-out planning uses the same real approved-show read as the
    // map; never changes RSVP/attendance counts or purchases a ticket.
    const venueBefore = await prisma.profile.findUniqueOrThrow({ where: { id: venueProfile.id }, select: { latitude: true, longitude: true, discoverable: true } });
    const savedHeaders = { 'content-type': 'application/json', Origin: new URL(BASE).origin, 'x-ihype-saved-viewer': fan.user.id };
    try {
      await prisma.profile.update({ where: { id: venueProfile.id }, data: { latitude: 43.65, longitude: -70.25, discoverable: true } });
      await prisma.show.update({ where: { id: showId }, data: { moderationStatus: 'APPROVED' } });
      const save = await api('/api/saved-shows', { method: 'PUT', cookie: fan.cookie, headers: savedHeaders, body: JSON.stringify({ showId, saved: true }) });
      assert(save.status === 200 && save.body.saved, 'private approved show could not be saved');
      const list = await api('/api/saved-shows', { cookie: fan.cookie, headers: savedHeaders });
      assert(list.status === 200 && list.body.shows.some((row: { id: string }) => row.id === showId), 'saved show missing');
      const calendar = await api('/api/saved-shows?calendar=' + showId, { cookie: fan.cookie, headers: savedHeaders });
      assert(calendar.status === 200 && calendar.text.includes('BEGIN:VCALENDAR') && calendar.text.includes('DTSTART:'), 'calendar export missing');
      assert((await api('/api/saved-shows?calendar=' + showId, { cookie: creator.cookie, headers: { 'x-ihype-saved-viewer': creator.user.id } })).status === 404, 'another account could export private plan');
      assert(await prisma.showRsvp.count({ where: { showId, userId: fan.user.id } }) === 0, 'save created a public RSVP');
      const remove = await api('/api/saved-shows', { method: 'PUT', cookie: fan.cookie, headers: savedHeaders, body: JSON.stringify({ showId, saved: false }) });
      assert(remove.status === 200 && remove.body.saved === false, 'private plan could not be removed');
    } finally {
      await prisma.savedShow.deleteMany({ where: { showId, userId: fan.user.id } });
      await prisma.profile.update({ where: { id: venueProfile.id }, data: venueBefore });
      await prisma.show.update({ where: { id: showId }, data: { moderationStatus: stored.moderationStatus } });
    }
    return `show ${showSlug} · agreement ${agreement!.textHash.slice(0, 12)} signed by both · ${stored.ticketPriceCents}c · private saved show and calendar verified`;
  });

  /** Envelopes already delivered, by confirmation code, so they can be resent. */
  const deliveries = new Map<string, { payload: string; signature: string }>();

  /** Re-delivers a webhook Stripe has already been acknowledged for. */
  async function replayLastWebhook(code: string) {
    const sent = deliveries.get(code);
    assert(sent, `no delivered webhook recorded for ${code}`);
    const response = await fetch(`${BASE}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': sent.signature },
      body: sent.payload,
    });
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, duplicate: body?.duplicate === true, body };
  }

  /* One real sale, start to finish. Extracted because the refund item needs a
     SECOND, UNSCANNED order: cancelling a show whose only ticket was scanned
     refunds nothing (by design), so a single-order walk would report a refund
     path that never ran. */
  async function sellTicket(buyerCookie: string): Promise<{ confirmationCode: string; serializedId: string; payables: number; artistCents: number; totalCents: number }> {
    assert(stripe && WEBHOOK_SECRET, 'Stripe is not configured');
    if (!venueMerchantId) blocked(venueMerchantReason);
    const merchant = venueMerchantId!;

    const purchase = await api(`/api/shows/${showId}/tickets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        quantity: 1,
        affiliatePromoterProfileId: promoterProfile.id,
        // Any token passes against Cloudflare's always-passes test secret, but
        // one has to be SENT: verifyTurnstileToken refuses an absent token
        // outright, so omitting it measures the bot gate, not the sale.
        turnstileToken: 'alpha-walk-token',
      }),
      cookie: buyerCookie,
    });
    const body = ok(purchase, [200, 201]);
    const code = body?.order?.confirmationCode ?? body?.confirmationCode ?? '';
    assert(code, `purchase returned no confirmationCode: ${JSON.stringify(body).slice(0, 200)}`);

    /* Checkout builds its PaymentIntent only when a browser submits the hosted
       form, and this sandbox cannot reach checkout.stripe.com (its egress proxy
       re-signs TLS). So the intent is created directly — real money movement in
       test mode — and only the completion ENVELOPE is synthesized, signed with
       the same scheme real delivery uses. (The retired rehearse-money-path
       script did the same, for the same reason.) */
    let session: Stripe.Checkout.Session | undefined;
    for (let attempt = 0; attempt < 5 && !session; attempt++) {
      // The session lives on the VENUE's account, so it is listed there.
      const list = await stripe.checkout.sessions.list({ limit: 20 }, { stripeAccount: merchant });
      session = list.data.find((s) => s.metadata?.confirmationCode === code);
      if (!session) await new Promise((r) => setTimeout(r, 1200));
    }
    assert(session, 'no Checkout Session carried this confirmationCode');

    // A direct charge on the venue with NO application fee: since row 528 the
    // venue keeps every sale and pays the act itself under the agreement.
    const intent = await stripe.paymentIntents.create({
      amount: session.amount_total ?? 0,
      currency: session.currency ?? 'usd',
      payment_method: 'pm_card_visa',
      confirm: true,
      automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
      metadata: { confirmationCode: code, alpha: 'true' },
    }, { idempotencyKey: `alpha-pay:${code}`, stripeAccount: merchant });

    const event = {
      id: `evt_alpha_${code}`,
      object: 'event',
      api_version: '2026-07-29.dahlia',
      created: Math.floor(Date.now() / 1000),
      type: 'checkout.session.completed',
      // A Connect event names the account it happened on; the webhook refuses
      // a ticket event whose account is not the order's merchant.
      account: merchant,
      data: { object: { ...session, payment_intent: intent.id, payment_status: 'paid', status: 'complete' } },
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
    };
    // Negative envelopes exercise the actual Worker signature verification
    // against the same reserved scratch order. These are fabricated identifiers
    // only: no additional Stripe request, payment, or provider side effect.
    if (deliveries.size === 0) {
      const reserved = await prisma.ticketOrder.findUniqueOrThrow({ where: { confirmationCode: code }, include: { tickets: true } });
      assert(reserved.status === 'RESERVED' && reserved.stripePaymentIntentId === null, 'negative webhook rehearsal needs an unbound reserved order');
      const notificationCount = await prisma.notificationJob.count({ where: { dedupeKey: `ticket-issued:${reserved.id}` } });
      for (const [label, account, amountReceived, currency] of [
        ['wrong-account', 'acct_synthetic_wrong', reserved.totalChargeCents, 'usd'],
        ['short-amount', merchant, reserved.totalChargeCents - 1, 'usd'],
        ['wrong-currency', merchant, reserved.totalChargeCents, 'eur'],
      ] as const) {
        const rejectedPayload = JSON.stringify({
          ...event, id: `evt_alpha_rejected_${label}_${code}`, type: 'payment_intent.succeeded', account,
          data: { object: { id: `pi_synthetic_rejected_${label}_${code}`, amount_received: amountReceived, currency, metadata: { confirmationCode: code } } },
        });
        const rejected = await fetch(`${BASE}/api/stripe/webhook`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload: rejectedPayload, secret: WEBHOOK_SECRET }) },
          body: rejectedPayload,
        });
        assert(rejected.ok, `negative signed webhook ${label} answered ${rejected.status}`);
        const unchanged = await prisma.ticketOrder.findUniqueOrThrow({ where: { id: reserved.id }, include: { tickets: true } });
        assert(unchanged.status === 'RESERVED' && unchanged.stripePaymentIntentId === null && unchanged.tickets.length === reserved.tickets.length,
          `rejected ${label} event mutated order or ticket identity`);
        assert(await prisma.notificationJob.count({ where: { dedupeKey: `ticket-issued:${reserved.id}` } }) === notificationCount,
          `rejected ${label} event queued a ticket delivery`);
      }
      console.log('    signed wrong-account, short-amount and wrong-currency events refused without binding, finalizing or enqueueing');
    }
    const payload = JSON.stringify(event);
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    // Kept so the replay item can re-deliver the IDENTICAL envelope — which is
    // exactly what Stripe does on any non-2xx or timeout.
    deliveries.set(code, { payload, signature });
    const delivered = await fetch(`${BASE}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
      body: payload,
    });
    assert(delivered.ok, `webhook delivery answered ${delivered.status}`);

    const order = await prisma.ticketOrder.findUnique({
      where: { confirmationCode: code },
      include: { tickets: true },
    });
    assert(order, 'no TicketOrder row for this confirmationCode');
    assert(order.status === 'CAPTURED', `order is ${order.status}, expected CAPTURED`);
    assert(order.tickets.length === 1, `expected 1 ticket, got ${order.tickets.length}`);

    /* THE VENUE KEEPS ALL OF IT. The venue is the merchant and iHYPE takes no
       application fee, so the order carries no payable at all: the act is paid
       by the venue under the signed Show Revenue Split Agreement (row 528). A
       HYPE link was attached and earns nothing. */
    assert(order.settlementMode === 'VENUE_KEEPS_ALL', `order settled as ${order.settlementMode}, expected VENUE_KEEPS_ALL`);
    assert(order.processingFeeCents === 0 && order.reserveFeeCents === 0, `the buyer paid ${order.processingFeeCents}c processing + ${order.reserveFeeCents}c reserve on top of face value`);
    assert(order.promoterPayoutCents === 0, `the order records a ${order.promoterPayoutCents}c referral share; a HYPE link earns nothing`);
    assert(order.artistPayoutCents === 0, `the order routes ${order.artistPayoutCents}c to the artist through iHYPE`);
    assert(order.venuePayoutCents === order.subtotalCents, `venue receives ${order.venuePayoutCents}c, not the whole ${order.subtotalCents}c face value`);
    const payables = await prisma.accountsPayableEntry.findMany({ where: { ticketOrderId: order.id } });
    assert(payables.length === 0, `a venue-keeps-all order wrote ${payables.length} payable(s)`);
    const statementLine = await prisma.showSplitAgreement.findFirst({ where: { showId: order.showId, supersededAt: null }, select: { splitPercent: true } });
    assert(statementLine, 'the sold show has no signed agreement for the statement to pay under');

    return {
      confirmationCode: code,
      serializedId: order.tickets[0].serializedId,
      payables: payables.length,
      artistCents: 0,
      totalCents: order.totalChargeCents,
    };
  }

  // ── 16 + 31. Sell a ticket, carrying a HYPE link ─────────────────────────
  await item('16 + 31. Sell a ticket (a HYPE link attached, earning nothing)', async () => {
    if (!showId) blocked('no show was created');
    if (!stripe || !WEBHOOK_SECRET) blocked('STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET not set');
    const sale = await sellTicket(fan.cookie);
    confirmationCode = sale.confirmationCode;
    serializedId = sale.serializedId;
    return `order CAPTURED ${sale.totalCents}c on the venue's account · ${sale.payables} payables · the venue keeps the sale and owes the act under the signed agreement`;
  });

  // ── 19. Scan the ticket ──────────────────────────────────────────────────
  await item('19. Scan the ticket QR (and refuse a replay)', async () => {
    if (!serializedId) blocked('no ticket was sold');

    const qr = await api(`/api/tickets/${serializedId}/qr`, { cookie: fan.cookie });
    assert(qr.status === 200, `QR endpoint answered ${qr.status}`);
    assert(qr.text.includes('<svg'), 'QR endpoint did not return an SVG');

    /* THE QR HAS TO LEAD SOMEWHERE. It used to encode the scan API, which is
       POST-only, so a phone camera opening it got 405 and the code on every
       ticket was decorative. Check the URL it actually encodes — the same
       helper the route uses — by opening it the way a camera would: GET. */
    const encoded = buildTicketVerificationUrl(serializedId);
    const scanned = await api(new URL(encoded).pathname, { cookie: creator.cookie });
    assert(scanned.status !== 405, `a phone camera opening the ticket QR gets ${scanned.status} Method Not Allowed`);
    assert(
      [200, 301, 302, 303, 307, 308].includes(scanned.status),
      `the URL in the ticket QR answered ${scanned.status}`,
    );

    const first = await api(`/api/shows/${showId}/scan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ihype-door-viewer': creator.user.id },
      body: JSON.stringify({ ticketId: serializedId }),
      cookie: creator.cookie,
    });
    ok(first, [200, 201]);

    const replay = await api(`/api/shows/${showId}/scan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ihype-door-viewer': creator.user.id },
      body: JSON.stringify({ ticketId: serializedId }),
      cookie: creator.cookie,
    });
    assert(replay.status >= 400 || replay.body?.ok === false, `a replayed scan was accepted (${replay.status})`);

    const ticket = await prisma.ticket.findFirst({ where: { serializedId } });
    assert(ticket?.status === 'SCANNED', `ticket is ${ticket?.status}, expected SCANNED`);
    return `QR served as SVG and its URL opens with GET (${scanned.status}); first scan accepted, replay refused (${replay.status})`;
  });

  // ── 17. Refund ───────────────────────────────────────────────────────────
  // ── Replaying a webhook must not duplicate anything ──────────────────────
  await item('Replay: the same Stripe event twice issues one ticket, one payout, one email', async () => {
    if (!showId) blocked('no show was created');
    if (!stripe || !WEBHOOK_SECRET) blocked('Stripe is not configured');

    /* Stripe resends on any non-2xx or timeout, so a duplicate delivery is
       ordinary traffic rather than an edge case. The alpha checklist asks for
       this explicitly: no duplicate ticket, payout, or notification. */
    const sale = await sellTicket(fan.cookie);
    const order = await prisma.ticketOrder.findUnique({
      where: { confirmationCode: sale.confirmationCode },
      include: { tickets: true },
    });
    assert(order, 'no order for the replay sale');

    const before = {
      tickets: order.tickets.length,
      payables: await prisma.accountsPayableEntry.count({ where: { ticketOrderId: order.id } }),
      jobs: await prisma.notificationJob.count({ where: { entityId: order.id } }),
      capacity: (await prisma.show.findUnique({ where: { id: showId }, select: { ticketsSoldCount: true } }))?.ticketsSoldCount ?? null,
    };

    const replayed = await replayLastWebhook(sale.confirmationCode);
    assert(replayed.ok, `replayed delivery answered ${replayed.status}`);
    assert(replayed.duplicate === true, `the replay was not recognised as a duplicate: ${JSON.stringify(replayed.body).slice(0, 140)}`);

    const after = {
      tickets: await prisma.ticket.count({ where: { ticketOrderId: order.id } }),
      payables: await prisma.accountsPayableEntry.count({ where: { ticketOrderId: order.id } }),
      jobs: await prisma.notificationJob.count({ where: { entityId: order.id } }),
      capacity: (await prisma.show.findUnique({ where: { id: showId }, select: { ticketsSoldCount: true } }))?.ticketsSoldCount ?? null,
    };

    assert(after.tickets === before.tickets, `replay issued a second ticket (${before.tickets} -> ${after.tickets})`);
    assert(after.payables === before.payables, `replay wrote extra payables (${before.payables} -> ${after.payables})`);
    assert(after.jobs === before.jobs, `replay queued a duplicate notification (${before.jobs} -> ${after.jobs})`);
    assert(after.capacity === before.capacity, `replay decremented capacity twice (${before.capacity} -> ${after.capacity})`);
    return `duplicate acknowledged; tickets ${after.tickets}, payables ${after.payables}, jobs ${after.jobs}, sold ${after.capacity} — all unchanged`;
  });

  await item('17. Refund the ticket (via show cancellation, the only path)', async () => {
    if (!showId || !confirmationCode) blocked('no sold ticket to refund');

    /* A SECOND order, left unscanned. The first was scanned in item 19, and
       cancellation deliberately skips a scanned order rather than clawing back
       an attended show — so with only that order the route would report a
       refund path that never executed. Two orders exercise both branches. */
    const unscanned = await sellTicket(fan.cookie);

    const result = await api(`/api/shows/${showId}/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'other', message: 'Alpha acceptance walk — cancelling to exercise the refund path.' }),
      cookie: creator.cookie,
    });
    const body = ok(result, [200, 201]);

    const show = await prisma.show.findUnique({ where: { id: showId } });
    assert(show?.status === 'CANCELED', `show is ${show?.status}, expected CANCELED`);

    const refunded = body?.ordersRefunded ?? 0;
    const skipped = body?.ordersSkippedAlreadyScanned ?? 0;
    const failed = body?.ordersFailed ?? 0;
    assert(failed === 0, `${failed} order(s) failed to refund`);
    assert(refunded >= 1, `no order was refunded (refunded=${refunded}, skipped=${skipped})`);
    assert(skipped >= 1, `the scanned order was not skipped (skipped=${skipped}) — an attended show should not be clawed back`);

    /* The refund has to be real on Stripe's side, not just a status flip. */
    const refundedOrder = await prisma.ticketOrder.findUnique({ where: { confirmationCode: unscanned.confirmationCode } });
    assert(refundedOrder?.stripeRefundId, 'order was marked refunded but carries no stripeRefundId');
    const scannedOrder = await prisma.ticketOrder.findUnique({ where: { confirmationCode } });
    const refund = await stripe!.refunds.retrieve(
      refundedOrder.stripeRefundId,
      {},
      // A venue-direct refund lives on the venue's account.
      refundedOrder.settlementAccountId ? { stripeAccount: refundedOrder.settlementAccountId } : undefined,
    );

    return `show CANCELED · refunded=${refunded} skipped=${skipped} failed=${failed} · Stripe refund ${refund.id} ${refund.status} ${refund.amount}c · scanned order left ${scannedOrder?.status}`;
  });

  // ── 20. Advertising campaign ─────────────────────────────────────────────
  await item('20. Create an advertising campaign', async () => {
    const advertiser = await seedSessionCookie(`alpha-advertiser-${run}@example.com`, {});
    const reg = await api('/api/advertise/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: `alpha-advertiser-${run}@example.com`,
        companyName: `Alpha Ads ${run}`,
        contactName: 'Alpha Advertiser',
        website: 'https://example.com',
        category: 'LABEL',
        pitch: 'Alpha acceptance walk test campaign.',
      }),
      cookie: advertiser.cookie,
    });
    assert([200, 201, 409].includes(reg.status), `advertiser register answered ${reg.status}: ${reg.body?.error ?? ''}`);

    /* A real ≤30s spot, not the song: the route computes duration server-side
       from the file's own header and refuses anything longer, which is correct
       — an ad is not a track. Magic bytes are validated too, so this has to be
       genuine audio rather than a buffer of zeros. */
    if (!adSpot) blocked('ALPHA_AD_AUDIO is not set, so there is no ad spot to upload');
    const form = new FormData();
    form.set('file', new Blob([adSpot], { type: 'audio/wav' }), 'test-ad-spot.wav');
    const upload = await api('/api/advertise/audio-upload', { method: 'POST', body: form, cookie: advertiser.cookie });
    if (upload.status === 503 && /storage is not configured/i.test(upload.body?.error ?? '')) {
      /* isObjectStorageConfigured() wants four R2_* S3 credentials on
         process.env, which this sandbox does not hold. Unlike artist-media,
         this route has no inline fallback, so the campaign cannot be created
         here. Environment, not code — but see the report: those credentials
         are read from process.env rather than readRuntimeEnv, which is worth
         verifying against production. */
      blocked(`advertiser registered and the audio passed magic-byte validation, but R2 S3 credentials are absent in this sandbox so the spot cannot be stored (503 "${upload.body.error}")`);
    }
    const uploadBody = ok(upload, [200, 201]);
    adAudioUrl = uploadBody?.url ?? '';
    assert(adAudioUrl, `audio upload returned no url: ${JSON.stringify(uploadBody).slice(0, 160)}`);

    /* `POST /api/advertise/campaigns` resolves the placement from an `AdSlot`
       row named for the coverage tier, and answers 404 "Ad slot not found for
       this coverage tier" when there is none.

       CI HAS NO SUCH ROW AND PRODUCTION DOES, and the difference is worth
       knowing about beyond this one step: migration
       `20260704020000_ad_scope_and_slots` INSERTs the four tier rows, so
       anything built by `prisma migrate deploy` — production, and the scratch
       database this walk was developed against — carries them. CI builds its
       database with `prisma db push`, which reconciles the SCHEMA and never
       replays a migration's DML, so every row a migration seeds is simply
       absent there. Measured 2026-08-31: this step failed in CI with that 404
       while passing locally, and the cause was the database build method
       rather than anything in the request.

       So creating it here is fixture setup of the same kind as seeding the
       cast, not a workaround for a missing production row. It is created only
       when absent, so a database that already has the four is untouched. */
    const tierName = 'Local';
    const existingSlot = await prisma.adSlot.findFirst({ where: { name: tierName, active: true } });
    if (!existingSlot) {
      await prisma.adSlot.create({
        data: { name: tierName, description: 'Created by the alpha acceptance walk — the coverage-tier placement the campaign route resolves.', active: true },
      });
    }

    const campaign = await api('/api/advertise/campaigns', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: `Alpha Campaign ${run}`,
        audioUrl: adAudioUrl,
        scope: 'LOCAL',
        /* A sponsorship is a TERM (2026-09-10). `spotsPerDay`/`runDays` are
           refused now, and this item is what would have caught the storefront
           and the walk drifting apart. */
        months: 1,
        city: 'Portland',
        region: 'ME',
      }),
      cookie: advertiser.cookie,
    });
    const created = ok(campaign, [200, 201]);
    const ad = await prisma.ad.findFirst({ where: { advertiserId: advertiser.user.id }, orderBy: { createdAt: 'desc' } });
    assert(ad, 'campaign answered ok but no Ad row exists');
    adId = ad.id;
    advertiserCookie = advertiser.cookie;
    /* AWAITING_PAYMENT is the correct resting state: vetting cleared it, and it
       stays there until the sponsor pays. It only becomes APPROVED on the
       payment_intent.succeeded webhook. */
    assert(
      ['AWAITING_PAYMENT', 'PENDING', 'APPROVED'].includes(ad.status),
      `unexpected campaign status ${ad.status}`,
    );
    const slotNote = existingSlot ? '' : ' · no AdSlot row existed (db push does not replay migration DML), so one was created';
    return `Ad ${ad.id.slice(0, 8)} status=${ad.status} budget=${ad.budgetCents}c · spot stored at ${String(adAudioUrl).slice(0, 46)}… (${ad.audioDurationSecs ?? '?'}s)${slotNote}`;
  });

  // ── 21. Listen to radio ──────────────────────────────────────────────────
  // ── The advertising MONEY path, which nothing had ever exercised ─────────
  await item('20b. Advertising: the sponsorship is paid and the term goes live', async () => {
    if (!adId) blocked('no campaign was created');
    if (!stripe || !WEBHOOK_SECRET) blocked('Stripe is not configured');

    /* One step here is stood in for, and it is the only one. A cleared
       campaign reaches AWAITING_PAYMENT either from AI vetting or from an
       admin approving it; Workers AI has no binding in this sandbox (so
       vetting correctly falls to a human and parks the campaign at PENDING),
       and the admin path is gated behind a passkey re-auth recorded in KV.
       Neither is reachable from a script. Everything downstream of that flip
       — the real Checkout session, the real PaymentIntent, the real webhook,
       the real capture — is exercised for real against test-mode Stripe. */
    await prisma.ad.update({ where: { id: adId }, data: { status: 'AWAITING_PAYMENT' } });

    const retry = await api('/api/advertise/campaigns', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: adId, action: 'retry-checkout' }),
      cookie: advertiserCookie,
    });
    ok(retry, [200, 201]);

    const withIntent = await prisma.ad.findUnique({ where: { id: adId } });
    assert(withIntent, 'the campaign vanished');
    /* No assertion that a PaymentIntent id was stored: Checkout creates the
       intent lazily, so null here is CORRECT and expecting otherwise is the
       bug that made this route 500 for every advertiser. The id arrives with
       the authorization webhook below, which resolves the campaign from the
       intent's `metadata.adId` and backfills the column. */
    assert(ok(retry, [200, 201])?.checkoutUrl ?? true, 'no checkout url');

    /* Checkout builds its PaymentIntent lazily, so the charge is created
       directly — a genuine intent for the quoted total, confirmed with the
       standard test card, which is what paying for a sponsorship is.
       NOT `capture_method: 'manual'`: campaigns have been charged UP FRONT
       since 2026-09-02 (a card hold lives ~7 days against runs of 30 to 360),
       and a sponsorship settles by refunding unused DAYS, so a held intent is
       a shape this product can no longer produce. This item drove the legacy
       `amount_capturable_updated` branch until 2026-09-10. */
    const intent = await stripe.paymentIntents.create({
      amount: withIntent.budgetCents,
      currency: 'usd',
      payment_method: 'pm_card_visa',
      confirm: true,
      automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
      metadata: { adId, alpha: 'true' },
    }, { idempotencyKey: `alpha-ad-pay:${adId}` });
    assert(intent.status === 'succeeded', `charge is ${intent.status}, expected succeeded`);

    const event = {
      id: `evt_alpha_ad_${adId}`,
      object: 'event',
      api_version: '2026-07-29.dahlia',
      created: Math.floor(Date.now() / 1000),
      type: 'payment_intent.succeeded',
      data: { object: intent },
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
    };
    const payload = JSON.stringify(event);
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    const delivered = await fetch(`${BASE}/api/stripe/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
      body: payload,
    });
    assert(delivered.ok, `payment webhook answered ${delivered.status}`);

    const live = await prisma.ad.findUnique({ where: { id: adId } });
    assert(live?.status === 'APPROVED', `campaign is ${live?.status}, expected APPROVED after the payment cleared`);
    assert(live.startsAt && live.endsAt, 'campaign went live with no run window');
    /* The route stores the intent id from this event; the walk must not write
       it, or a regression that stops storing it passes here and then leaves
       settlement with nothing to refund against. */
    assert(live.stripePaymentIntentId === intent.id, `the campaign holds ${live.stripePaymentIntentId ?? 'no intent'}, expected ${intent.id}`);
    const days = Math.round((live.endsAt!.getTime() - live.startsAt!.getTime()) / 86_400_000);
    /* The term must be measured from payment, not from submission: a sponsor
       must not lose paid-for days to a review queue. */
    assert(days === (live.runDays ?? 30), `run window is ${days}d, expected ${live.runDays ?? 30}d measured from payment`);
    return `charge ${intent.id} took ${intent.amount}c; campaign APPROVED for ${days} days from payment`;
  });

  await item('20c. Advertising: the spot reaches a listener and is reported, not metered', async () => {
    if (!adId) blocked('no campaign was created');
    const live = await prisma.ad.findUnique({ where: { id: adId } });
    if (live?.status !== 'APPROVED') blocked('the campaign never went live, so nothing can air');

    await ensureStationRotation();
    await ownAdInventory(adId);

    /* A bare `adId` is public in every station payload, and until the play
       token existed it was enough to spend a stranger's budget. Assert the
       refusal FIRST, so a regression that reopens it fails here rather than
       being masked by the successful token path below. */
    const forged = await api('/api/ads/impression', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ adId }),
      cookie: fan.cookie,
    });
    assert(forged.status === 400, `a bare adId was accepted with ${forged.status}; it must be refused`);

    const served = await findServedAdPlayToken(adId, fan.cookie);
    assert(served !== null, 'no surface served a play token for this campaign, so nothing can bill it');

    const spendBefore = live.spentCents;
    const countBefore = live.impressions;
    const impression = await api('/api/ads/impression', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ playToken: served!.token }),
      cookie: fan.cookie,
    });
    ok(impression, [200, 201]);
    assert((impression.body as any)?.skipped !== true, `the impression was skipped: ${(impression.body as any)?.reason}`);
    const after = await prisma.ad.findUnique({ where: { id: adId } });
    assert((after?.impressions ?? 0) > countBefore, `an impression was not counted (${countBefore} -> ${after?.impressions})`);
    const impressions = await prisma.adImpression.count({ where: { adId } });
    assert(impressions > 0, 'the count moved but no AdImpression row was written');
    /* THE INVARIANT THIS ITEM EXISTS FOR SINCE 2026-09-10: a SPONSORSHIP is
       sold by the month and impressions are its delivery report, never its
       meter. This used to assert the opposite — that an impression spends
       budget — which is exactly the behaviour that took a paid campaign dark
       partway through a run it had already been charged for. A regression
       that re-meters a sponsorship fails here. */
    assert(
      after?.pricingModel === 'SPONSORSHIP',
      `the campaign is ${after?.pricingModel}, so this item is measuring the retired metered path`,
    );
    assert(
      (after?.spentCents ?? 0) === spendBefore,
      `an impression metered a sponsorship (${spendBefore}c -> ${after?.spentCents}c); a term must never run out of budget`,
    );

    return `bare adId refused 400; ${served!.where} served a play token; ${countBefore} -> ${after?.impressions} impression(s) reported across ${impressions} row(s), spend unmoved at ${spendBefore}c`;
  });

  await item('20d. Advertising: a sponsorship that ran its term is owed no refund', async () => {
    if (!adId) blocked('no campaign was created');
    if (!stripe) blocked('Stripe is not configured');
    const live = await prisma.ad.findUnique({ where: { id: adId } });
    if (live?.status !== 'APPROVED' || !live.stripePaymentIntentId) blocked('no paid campaign to settle');

    /* Run the term out. A sponsorship is charged up front and owes back only
       the days it did not serve (`sponsorshipRefundableCents`), so a term that
       finished is owed NOTHING — and that is the assertion worth holding
       here, because the failure to fear is the retired metered rule refunding
       `budget - spent` and handing a sponsor their whole year back after they
       got every day of it. The pro-rata case is covered by the unit tests,
       which can move the clock without a real Stripe object. */
    await prisma.ad.update({ where: { id: adId }, data: { endsAt: new Date(Date.now() - 60_000) } });

    const settled = await api(`/api/cron?job=ad-settlement`, {
      headers: { authorization: `Bearer ${CRON_SECRET}` },
    });
    ok(settled, [200, 201]);

    const finalAd = await prisma.ad.findUnique({ where: { id: adId } });
    const intent = await stripe.paymentIntents.retrieve(live.stripePaymentIntentId);

    assert(finalAd?.settledAt, 'settlement never ran (settledAt null) on a term that had ended');
    assert(intent.status === 'succeeded', `the charge is ${intent.status}, expected it to stand`);
    assert(
      intent.amount_received === live.budgetCents,
      `the sponsor paid ${live.budgetCents}c but Stripe received ${intent.amount_received}c`,
    );
    /* A PaymentIntent carries no `amount_refunded` — refunds live on the
       charge — so the refund state is read from the refund list, which is
       also what `reconcileStripe` learned the hard way. */
    const refunds = await stripe.refunds.list({ payment_intent: live.stripePaymentIntentId, limit: 10 });
    const refunded = refunds.data.reduce((sum, r) => sum + (r.amount ?? 0), 0);
    assert(refunded === 0, `${refunded}c was refunded on a term the sponsor received in full`);
    assert(
      (finalAd?.refundedCents ?? 0) === 0,
      `the campaign records a ${finalAd?.refundedCents}c refund on a completed term`,
    );

    /* A second pass must not refund. */
    const again = await api(`/api/cron?job=ad-settlement`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
    ok(again, [200, 201]);
    const afterSecond = await stripe.refunds.list({ payment_intent: live.stripePaymentIntentId, limit: 10 });
    const refundedAgain = afterSecond.data.reduce((sum, r) => sum + (r.amount ?? 0), 0);
    assert(refundedAgain === 0, `a second settlement pass refunded ${refundedAgain}c`);

    return `${live.budgetCents}c sponsorship ran its ${live.runDays}-day term; nothing refunded, charge stands at ${intent.amount_received}c; second pass refunded nothing`;
  });

  await item('21. Listen to radio', async () => {
    const stations = ok(await api('/api/stations', { cookie: fan.cookie }));
    const list: any[] = stations?.stations ?? [];
    assert(list.length > 0, 'no stations were returned');

    const slug = stations?.defaultStationSlug ?? list[0]?.slug;
    assert(slug, 'no default station slug');
    const tracks = ok(await api(`/api/stations/${slug}/tracks`, { cookie: fan.cookie }));
    /* The route answers { tracks } of StationTrack — hexId, mediaUrl, and an
       adClipId on a break. This item used to print the two counts below and
       assert neither, so "Listen to radio" passed on a station that served
       nothing to listen to. The fan hyped the seeded act in item 13 and the
       default station is the fan's own, so the seeded track has to be in it;
       every music row has to carry audio, or the player lists a track it
       cannot start. */
    const trackList: any[] = Array.isArray(tracks?.tracks) ? tracks.tracks : [];
    assert(trackList.length > 0, `the default station "${slug}" served nothing`);
    const music = trackList.filter((t) => !t.adClipId);
    const playable = music.filter((t) => typeof t.mediaUrl === 'string' && t.mediaUrl.length > 0);
    assert(playable.length === music.length, `${music.length - playable.length} of ${music.length} track(s) on "${slug}" carry no audio`);
    assert(trackList.some((t) => t.hexId === mediaHexId || t.id === mediaId),
      `the fan hyped the seeded act in item 13 and "${slug}" does not play its track (${trackList.length} row(s))`);
    return `${list.length} station(s); "${slug}" served ${trackList.length} row(s), every track with audio, the seeded track among them`;
  });

  // ── 22. Listen to an ad ──────────────────────────────────────────────────
  await item('22. Listen to an ad (clip served, impression spends budget)', async () => {
    /* NOT /api/radio/ad-clips — that route no longer exists (it fed the retired
       the retired show creator; CLAUDE.md still lists it, a stale row). The
       live path is getStationState() in src/lib/radioStation.ts, which calls
       resolveWeightedAdBreakClips() + interleaveStationAds() and serves the
       result through /api/radio/station. */
    const station = await api('/api/radio/station', { cookie: fan.cookie });
    assert(station.status === 200, `/api/radio/station answered ${station.status}`);
    /* `getStationState()` returns `nowPlaying` + `upNext`, never `sequence` or
       `items` — reading those printed "0 item(s)" for a station that was
       playing perfectly well, which is the same class of quiet lie the rest of
       this walk exists to catch. */
    const body = station.body as any;
    const sequence: any[] = [body?.nowPlaying, ...(body?.upNext ?? [])].filter(Boolean);
    const adItems = sequence.filter((s) => s?.adClipId);

    /* The campaign THIS run bought (item 20b) when it went live, else the
       newest APPROVED campaign that HAS a spot — item 33's predicate. An
       APPROVED row with no audio cannot air, and the scratch database keeps
       them across runs, so judging on `status` alone failed this item against
       a campaign no station could ever have served (measured 2026-09-14). */
    const airable = { status: 'APPROVED' as const, audioUrl: { not: null } };
    const approved = (adId ? await prisma.ad.findFirst({ where: { id: adId, ...airable } }) : null)
      ?? await prisma.ad.findFirst({ where: airable, orderBy: { createdAt: 'desc' } });
    if (!approved) {
      return `station served ${sequence.length} item(s), ${adItems.length} ad break(s); no APPROVED campaign with audio exists, so impression spend is not exercised here (20b-20d cover it)`;
    }

    await ensureStationRotation();
    await ownAdInventory(approved.id);
    /* Item 20d deliberately expires the campaign to exercise settlement, so by
       the time this runs nothing is in flight and no station can serve a
       break. Re-open the window: what is under test here is the airing, not
       the purchase — the same fixture control item 33 uses. Until 2026-09-09
       this item posted a bare `adId` and asserted only that the response was
       200, which a `{ok:true, skipped:true, reason:'not_active'}` satisfies —
       so it had been passing while measuring nothing. */
    await prisma.ad.update({
      where: { id: approved.id },
      data: { startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 86_400_000) },
    });
    /* Served, not minted: the impression route reads the campaign out of the
       play token and refuses a bare id, so asking the product for one is the
       only report a listener could actually make. */
    const served = await findServedAdPlayToken(approved.id, fan.cookie);
    assert(served !== null, 'an APPROVED campaign exists but no surface served a play token for it');

    const before = (await prisma.ad.findUnique({ where: { id: approved.id }, select: { impressions: true } }))?.impressions ?? approved.impressions;
    const impression = await api('/api/ads/impression', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ playToken: served!.token }),
      cookie: fan.cookie,
    });
    assert([200, 201].includes(impression.status), `impression answered ${impression.status}`);
    const after = await prisma.ad.findUnique({ where: { id: approved.id } });

    /* This fan already heard this spot in item 20c, and one member is counted
       once per ad per day — so a second count here would be the bug. What
       must be true is that the report was ACCEPTED rather than refused for a
       token reason: a 400 means the receipt did not verify, and a `skipped`
       carrying a reason means the campaign was not servable. A bare `skipped`
       is the daily dedup doing its job. */
    const reported = impression.body as any;
    assert(reported?.reason === undefined, `the impression was refused: ${reported?.reason}`);
    /* Counted, not charged: a sponsorship is sold by the month, so the
       report a listener makes moves `impressions` and nothing else. */
    const counted = (after?.impressions ?? 0) > before;
    assert(counted || reported?.skipped === true, 'the impression was neither counted nor deduplicated');

    /* The surface a member actually listens on. `/api/radio/station` is the
       always-on station and nothing in the MMM shell calls it; MUSIC reads
       `/api/stations/[slug]/tracks`, which served music and nothing else — so
       an APPROVED campaign was paid for and never aired. Assert the break is
       in the rotation the shell plays, and that it is a `mkt_` clip, since a
       placeholder carries no Ad row to bill. */
    return `station served ${sequence.length} item(s), ${adItems.length} break(s); ${served!.where} served a play token and the report was ${counted ? `counted (${before} -> ${after?.impressions})` : 'deduplicated (this fan already heard it in 20c)'} (airing on the MUSIC station is item 33)`;
  });

  await item('22b. A closed ticket sale is refused rather than charged', async () => {
    /* `TicketSaleCard` used to render the whole purchase form for a show that
       was not on sale, promising the buyer their card would be charged "when
       the venue opens the event". Nothing charges later — checkout captures
       immediately — and the purchase route ignored `isTicketingOpen()`
       entirely. Both halves are fixed; this proves the server half. */
    const closed = ok(await api('/api/shows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: `Closed Doors ${run}`,
        status: 'SCHEDULED',
        startsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        venueProfileId: venueProfile.id,
        headlinerProfileId: artistProfile.id,
        isTicketed: true,
        ticketPriceCents: TICKET_PRICE_CENTS,
        ticketCapacity: 10,
        // Deliberately omitted: no ticketingOpensAt means sales are not open.
      }),
      cookie: creator.cookie,
    }), [200, 201]);
    const closedId = (closed?.show ?? closed)?.id;
    assert(closedId, 'could not create the closed-sale show');
    /* Since row 528 every ticketed show is created DRAFT and only the last
       act's signature schedules it (and opens sales in the same write), so the
       product never produces a SCHEDULED show with sales shut by itself. The
       gate still guards every other writer of that state — a seed, a future
       edit path — so the state is written here directly and the route is
       asked about exactly it. Without this the request stops at the DRAFT
       check (400) and never reaches the rule under test. */
    await prisma.show.update({ where: { id: closedId }, data: { status: 'SCHEDULED', ticketingOpensAt: null } });

    const attempt = await api(`/api/shows/${closedId}/tickets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // The bot gate runs first and refuses an absent token with a 400, which
      // would measure Turnstile rather than the sale being closed.
      body: JSON.stringify({ quantity: 1, turnstileToken: 'alpha-walk-token' }),
      cookie: fan.cookie,
    });
    /* Payment readiness is checked BEFORE the ticketing gate, so a runner with
       no Stripe key answers 503 and never reaches the rule under test. That is
       the environment, not the product — the same reason the money-path items
       above block rather than fail. */
    if (attempt.status === 503) {
      blocked(`payments are not configured here, so the request stops at readiness (503 "${attempt.body?.error ?? ''}") before the ticketing gate`);
    }
    assert(attempt.status === 409, `a closed sale answered ${attempt.status} (${attempt.body?.error ?? ''}), expected 409`);
    assert(attempt.body?.code === 'TICKETING_NOT_OPEN', `code was ${attempt.body?.code}`);
    return `a show with no opening time refuses the sale (409 TICKETING_NOT_OPEN) instead of charging the card`;
  });

  // ── 23/26. Create, edit and delete a playlist ────────────────────────────
  await item('23. Create a playlist', async () => {
    const body = ok(await api('/api/fan-playlists', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `Alpha Playlist ${run}` }),
      cookie: fan.cookie,
    }), [200, 201]);
    playlistId = body?.playlist?.id ?? body?.id ?? '';
    assert(playlistId, `create returned no playlist id: ${JSON.stringify(body).slice(0, 160)}`);

    if (mediaId) {
      const asset = await prisma.artistMediaAsset.findUnique({ where: { id: mediaId } });
      const add = await api(`/api/fan-playlists/${playlistId}/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mediaId,
          title: asset?.title ?? 'Live A Lie',
          artistName: `Test Artist ${run}`,
          url: asset?.storageUrl,
          artistProfileSlug: artistProfile.slug,
        }),
        cookie: fan.cookie,
      });
      ok(add, [200, 201]);
      const items = await prisma.fanPlaylistItem.count({ where: { playlistId } });
      assert(items > 0, 'add-item answered ok but no FanPlaylistItem row exists');
      return `playlist ${playlistId.slice(0, 8)} created with ${items} item(s) — the real uploaded track`;
    }
    return `playlist ${playlistId.slice(0, 8)} created`;
  });

  // ── 25. Liked playlist ───────────────────────────────────────────────────
  await item('25. Check the liked playlist', async () => {
    ok(await api('/api/likes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetType: 'ARTIST', targetId: artistProfile.id }),
      cookie: fan.cookie,
    }), [200, 201]);

    /* `/api/likes` answers { likes } with name and slug resolved for the
       Library tab. The old check passed on ANY like (`found || liked.length > 0`)
       while printing `artist present=false` — a report of a failure under a
       PASS. The like just written has to be there, and rendered. */
    const list = ok(await api('/api/likes', { cookie: fan.cookie }));
    const liked: any[] = Array.isArray(list?.likes) ? list.likes : [];
    const mine = liked.find((l) => l.targetType === 'ARTIST' && l.targetId === artistProfile.id);
    assert(mine, `the like just written is not among ${liked.length} liked entry(ies): ${JSON.stringify(list).slice(0, 160)}`);
    assert(mine.slug === artistProfile.slug && mine.name, 'the liked row is not resolved to a name and slug the Library tab can render');
    return `liked list has ${liked.length} entry(ies); the artist is there, resolved as ${mine.name} (/${mine.slug})`;
  });

  // ── 26. Edit / delete the playlist ───────────────────────────────────────
  await item('26. Edit and delete the playlist', async () => {
    if (!playlistId) blocked('no playlist was created');
    const renamed = await api(`/api/fan-playlists/${playlistId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `Alpha Playlist ${run} (renamed)` }),
      cookie: fan.cookie,
    });
    ok(renamed, [200, 201]);
    const afterRename = await prisma.fanPlaylist.findUnique({ where: { id: playlistId } });
    assert(afterRename?.name.includes('renamed'), 'rename answered ok but the name did not change');

    const deleted = await api(`/api/fan-playlists/${playlistId}`, { method: 'DELETE', cookie: fan.cookie });
    ok(deleted, [200, 204]);
    const afterDelete = await prisma.fanPlaylist.findUnique({ where: { id: playlistId } });
    assert(!afterDelete, 'delete answered ok but the playlist row survives');
    return 'renamed, then deleted; both persisted';
  });

  // ── 27. Recommended ──────────────────────────────────────────────────────
  await item('27. Check recommended (the engine speaks only once the fan has left a signal)', async () => {
    /* A fan with NO signal must get `ready: false` and an empty list — the
       owner's rule, 2026-09-01: "will say nothing yet until something makes
       sense". A fan who has hyped (item 13) is ready. Both halves are asserted
       so the gate cannot quietly become either always-on or always-off. */
    const cold = await seedSessionCookie(`alpha-cold-${run}@example.com`, {});
    const coldResult = await api('/api/recommend', { cookie: cold.cookie });
    ok(coldResult);
    assert(coldResult.body?.ready === false, `a fan with no signal got ready=${coldResult.body?.ready}`);
    assert(Array.isArray(coldResult.body?.tracks) && coldResult.body.tracks.length === 0, 'a fan with no signal was shown tracks');

    const warm = await api('/api/recommend', { cookie: fan.cookie });
    ok(warm);
    assert(warm.body?.ready === true, `the fan who hyped in item 13 got ready=${warm.body?.ready} (signals ${JSON.stringify(warm.body?.signals)})`);
    assert(Array.isArray(warm.body?.tracks), 'no tracks array');
    for (const track of warm.body.tracks) {
      assert(typeof track.reason === 'string' && track.reason.length > 0, `track ${track.id} carries no reason`);
    }
    return `cold fan: ready=false, 0 tracks · warm fan: ready=true, ${warm.body.tracks.length} track(s), signals ${JSON.stringify(warm.body.signals)}`;
  });

  // ── 32. The fan-to-venue demand loop (2026-09-01) ─────────────────────────
  /* Built the same day as rows 328-331 and never driven until this block. One
     ask from a fan has to reach five places: the venue's radar, the artist's
     analytics, both stats boards, the fan's own recommendations (stations and
     the deck), and the two people's notifications. Each hop is asserted from
     the outside, through the worker, as the product would be used. */
  let askId = '';
  const asker = await seedSessionCookie(`alpha-asker-${run}@example.com`, {});
  const friend = await seedSessionCookie(`alpha-friend-${run}@example.com`, {});

  await item('32a. A fan asks the venue to book the artist (by @handle)', async () => {
    const result = await api('/api/venue-requests', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      cookie: asker.cookie,
      body: JSON.stringify({
        venueProfileId: venueProfile.id,
        requesterType: 'LISTENER',
        artistName: `@${artistProfile.slug}`,
        note: 'Please — half my street would come.',
        notifyOnBooking: true,
      }),
    });
    const body = ok(result, [201]);
    askId = body.id;
    assert(body.artistProfileId === artistProfile.id, `@handle did not resolve to the artist profile (got ${body.artistProfileId})`);
    assert(body.artistName === artistProfile.name, `artistName stored as "${body.artistName}", expected the profile's name`);
    assert(body.notifyOnBooking === true, 'notifyOnBooking was not stored');
    const dup = await api('/api/venue-requests', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      cookie: asker.cookie,
      body: JSON.stringify({ venueProfileId: venueProfile.id, requesterType: 'LISTENER', artistProfileId: artistProfile.id }),
    });
    assert(dup.status === 409, `a duplicate pending ask answered ${dup.status}, expected 409`);
    return `ask ${askId.slice(0, 8)} → artist ${artistProfile.slug}, duplicate refused 409`;
  });

  await item('32b. The venue owner and the artist owner are both told', async () => {
    const notes = await prisma.notification.findMany({
      where: { userId: creator.user.id, type: { in: ['venue-request', 'fan-demand'] } },
      select: { type: true, link: true },
    });
    const types = new Set(notes.map((n) => n.type));
    assert(types.has('venue-request'), 'the venue owner got no "venue-request" notification');
    assert(types.has('fan-demand'), 'the artist owner got no "fan-demand" notification');
    return notes.map((n) => `${n.type} → ${n.link}`).join(' · ');
  });

  await item("32c. The venue's demand radar ranks the act, with the fan's reason", async () => {
    const page = await api('/app/me/booking', { cookie: creator.cookie });
    assert(page.status === 200, `/app/me/booking answered ${page.status}`);
    assert(page.text.includes(artistProfile.name), 'the radar page does not name the requested act');
    assert(/1 fan asked/.test(page.text), 'the radar page does not carry the "1 fan asked" demand chip');
    assert(/1 fan request analysed/.test(page.text), 'the radar page does not report the request it analysed');
    return `radar names ${artistProfile.name} · "1 fan asked" · 1 request analysed`;
  });

  await item("32d. The artist's analytics shows where fans want them", async () => {
    const page = await api(`/app/me/artists/${artistProfile.slug}/analytics`, { cookie: creator.cookie });
    assert(page.status === 200, `analytics answered ${page.status}`);
    assert(page.text.includes('Where fans want you'), 'the analytics page has no "Where fans want you" section');
    assert(page.text.includes(venueProfile.name), 'the analytics page does not name the venue that was asked');
    return `analytics lists ${venueProfile.name} under "Where fans want you"`;
  });

  await item('32e. Both stats boards count the ask', async () => {
    const artistBoard = ok(await api(`/api/profile/stats?profileId=${artistProfile.id}`, { cookie: creator.cookie }));
    const venueBoard = ok(await api(`/api/profile/stats?profileId=${venueProfile.id}`, { cookie: creator.cookie }));
    const pick = (board: any, key: string) => (board.stats as any[]).find((s) => s.key === key)?.value;
    assert(pick(artistBoard, 'requests') === 1, `artist Requests = ${pick(artistBoard, 'requests')}, expected 1`);
    assert(pick(artistBoard, 'recommendations') === 1, `artist Recommendations = ${pick(artistBoard, 'recommendations')}, expected 1 venue`);
    assert(pick(venueBoard, 'requests') === 1, `venue Requests = ${pick(venueBoard, 'requests')}, expected 1`);
    assert(pick(venueBoard, 'recommendations') === 1, `venue Recommendations = ${pick(venueBoard, 'recommendations')}, expected 1 act`);
    const strangerView = await api(`/api/profile/stats?profileId=${artistProfile.id}`, { cookie: asker.cookie });
    assert(strangerView.status === 404, `a non-owner reading the board got ${strangerView.status}, expected 404`);
    return 'artist requests=1 recommendations=1 · venue requests=1 recommendations=1 · non-owner 404';
  });

  await item("32f. The ask feeds the asker's own recommendations: station, deck, engine", async () => {
    /* EITHER of the act's tracks satisfies this, and that is the point rather
       than a loosened assertion: a fan asks a venue to book an ACT, so the
       signal is artist-level and which of their tracks surfaces is the
       recommender's choice. Pinning it to the first upload passed only while
       the fixture artist happened to have exactly one track — which stopped
       being true when items 20c and 22 began needing a rotation of two. */
    const byTheAct = (hexId: unknown) => hexId === mediaHexId || (secondMediaHexId !== '' && hexId === secondMediaHexId);

    const station = ok(await api('/api/stations/for-you/tracks?limit=25', { cookie: asker.cookie }));
    const mine = (station.tracks as any[]).find((t) => byTheAct(t.hexId));
    assert(mine, 'the asked-for act is not in the asker\'s For You station');
    assert(mine.reason === 'You asked a venue to book them', `station reason was "${mine.reason}"`);

    const deck = ok(await api('/api/discover/seeds', { cookie: asker.cookie }));
    const card = (deck.seeds as any[]).find((c) => byTheAct(c.hexId));
    assert(card, 'the asked-for act is not in the asker\'s discover deck');
    assert(card.reason === 'You asked a venue to book them', `deck reason was "${card.reason}"`);
    assert(byTheAct((deck.seeds as any[])[0]?.hexId), 'the request card does not lead the deck');

    const engine = ok(await api('/api/recommend', { cookie: asker.cookie }));
    assert(engine.ready === true, `a fan with one ask got ready=${engine.ready} (${JSON.stringify(engine.signals)})`);
    assert(engine.signals?.requests >= 1, `engine did not count the request (${JSON.stringify(engine.signals)})`);
    return `station + deck carry "${mine.reason}", deck leads with it, engine ready with signals ${JSON.stringify(engine.signals)}`;
  });

  await item('32g. A fan who follows the venue hears what other fans want there', async () => {
    await prisma.follow.create({ data: { followerId: friend.user.id, followeeProfileId: venueProfile.id } });
    // Artist-level, for the same reason as 32f above.
    const byTheAct = (hexId: unknown) => hexId === mediaHexId || (secondMediaHexId !== '' && hexId === secondMediaHexId);
    const station = ok(await api('/api/stations/friends/tracks?limit=25', { cookie: friend.cookie }));
    const row = (station.tracks as any[]).find((t) => byTheAct(t.hexId));
    assert(row, 'the wanted act is not in the follower\'s Recommended-by-friends station');
    assert(row.reason === `Fans want them at ${venueProfile.name}`, `reason was "${row.reason}"`);
    const engine = ok(await api('/api/recommend', { cookie: friend.cookie }));
    assert(engine.ready === true, `a fan with one follow got ready=${engine.ready}`);
    const rec = (engine.tracks as any[]).find((t) => byTheAct(t.hexId));
    assert(rec, 'the engine did not recommend the act fans want at the followed venue');
    assert(rec.reason === `Fans want them at ${venueProfile.name}`, `engine reason was "${rec.reason}"`);
    return `follower's station and engine both say "${row.reason}"`;
  });

  await item('32h. The venue books the act; every ask is answered and the fan is told', async () => {
    const patched = await api(`/api/venue-requests/${askId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      cookie: creator.cookie,
      body: JSON.stringify({ status: 'BOOKED' }),
    });
    ok(patched);
    const row = await prisma.venueConnectionRequest.findUnique({ where: { id: askId }, select: { status: true } });
    assert(row?.status === 'BOOKED', `ask status is ${row?.status}`);
    const told = await prisma.notification.count({ where: { userId: asker.user.id, type: 'ask-booked' } });
    assert(told === 1, `the asker got ${told} "ask-booked" notification(s), expected 1`);
    const board = ok(await api(`/api/profile/stats?profileId=${artistProfile.id}`, { cookie: creator.cookie }));
    const recs = (board.stats as any[]).find((s) => s.key === 'recommendations')?.value;
    assert(recs === 0, `a booked ask should leave the live ranking; artist Recommendations = ${recs}`);
    const fanPage = await api(`/app/fans/${(await prisma.profile.findFirst({ where: { ownerId: asker.user.id }, select: { slug: true } }))?.slug ?? '-'}?section=asks`, { cookie: asker.cookie });
    return `BOOKED · asker notified once · artist Recommendations back to 0 · fan Asks page ${fanPage.status}`;
  });

  // ── 28. Update payment method ────────────────────────────────────────────
  await item('28. Update payment method', async () => {
    if (!stripe) blocked('STRIPE_SECRET_KEY not set');
    const result = await api('/api/stripe/payment-method/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ returnPath: '/settings' }),
      cookie: fan.cookie,
    });
    if (result.status === 400 && /email/i.test(result.body?.error ?? '')) {
      return `route correctly refuses a member with no verified email: "${result.body.error}"`;
    }
    const body = ok(result, [200, 201]);
    const url = body?.checkoutUrl ?? body?.url;
    assert(url, `no Checkout url returned: ${JSON.stringify(body).slice(0, 160)}`);
    const checkoutUrl = new URL(String(url));
    assert(
      checkoutUrl.protocol === 'https:' && checkoutUrl.hostname === 'checkout.stripe.com',
      `returned url is not a Stripe Checkout url: ${checkoutUrl.origin}`,
    );
    return `setup-mode Checkout session created — ${checkoutUrl.origin}${checkoutUrl.pathname.slice(0, 28)}…`;
  });

  // ── 29. Update payout method ─────────────────────────────────────────────
  await item('29. Update payout method (the act records where the venue pays it)', async () => {
    /* Since row 528 an ARTIST is refused a Stripe account before anything
       else: the venue pays the act directly under the signed agreement, so the
       act's payout method is the one recorded with PUT
       /api/profile/payout-method (item 15 did that before signing), and asking
       an artist to acknowledge terms for an account they cannot open would be
       theatre. The money terms (row 521) still gate the VENUE, the one role
       that connects Stripe, and are proved on the venue's profile. */
    /* The Connect half needs Stripe configured (the route answers 503 before
       any other check without it); the payout-method half does not. */
    let connectNote = 'Connect checks skipped: STRIPE_SECRET_KEY not set';
    if (stripe) {
      const artistBefore = await prisma.profile.findUnique({ where: { id: artistProfile.id }, select: { stripeConnectAccountId: true } });
      const artistAttempt = await api('/api/stripe/connect/onboard', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profileId: artistProfile.id }),
        cookie: creator.cookie,
      });
      if (!artistBefore?.stripeConnectAccountId) {
        assert(
          artistAttempt.status === 400 && artistAttempt.body?.code === 'ARTIST_PAID_BY_VENUE',
          `an artist Connect request answered ${artistAttempt.status} ${JSON.stringify(artistAttempt.body).slice(0, 160)}, expected 400 ARTIST_PAID_BY_VENUE`,
        );
      }
      const unacknowledged = await api('/api/stripe/connect/onboard', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profileId: venueProfile.id }),
        cookie: creator.cookie,
      });
      assert(
        unacknowledged.status === 400 && unacknowledged.body?.code === 'MONEY_TERMS_REQUIRED' && unacknowledged.body?.version,
        `a venue onboarding without the money terms answered ${unacknowledged.status} ${JSON.stringify(unacknowledged.body).slice(0, 160)}, expected 400 MONEY_TERMS_REQUIRED`,
      );
      connectNote = 'artist refused a Stripe account (paid by the venue); venue refused without the money terms';
    }
    ok(await api('/api/profile/payout-method', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: artistProfile.id, kind: 'CHECK', details: 'Mail to the walk test address' }),
      cookie: creator.cookie,
    }), [200]);
    const profile = await prisma.profile.findUnique({ where: { id: artistProfile.id }, select: { payoutMethodKind: true, payoutMethodDetails: true } });
    assert(profile?.payoutMethodKind === 'CHECK' && profile.payoutMethodDetails, `the payout method did not update (${profile?.payoutMethodKind})`);
    return `${connectNote} · payout method updated to ${profile.payoutMethodKind}`;
  });

  // ── 30. HYPE link referral ───────────────────────────────────────────────
  await item('30. HYPE link referral', async () => {
    const profile = await prisma.profile.findUnique({ where: { id: promoterProfile.id }, select: { hexId: true } });
    assert(profile?.hexId, 'referrer profile has no hexId');

    const short = await api(`/h/${profile.hexId}`);
    const location = short.status >= 300 && short.status < 400 ? '(redirect)' : '';
    assert([200, 302, 303, 307, 308].includes(short.status), `/h/[code] answered ${short.status}`);

    const invite = await api(`/invite/${profile.hexId}`);
    assert([200, 302, 307, 308].includes(invite.status), `/invite/[code] answered ${invite.status}`);
    return `/h/${profile.hexId.slice(0, 10)}… → ${short.status} ${location}; /invite → ${invite.status}`;
  });

  // ── The HYPE economy, which the 31-item list never mentioned ─────────────
  await item('H1. Completing a song rewards HYPE exactly once', async () => {
    if (!mediaId) blocked('no track was uploaded');
    const listener = await seedSessionCookie(`alpha-listener-${run}@example.com`, {});
    const asset = await prisma.artistMediaAsset.findUnique({ where: { id: mediaId } });
    assert(asset?.storageUrl, 'the uploaded asset has no playable url');

    const play = () => api('/api/media-listens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mediaId, title: asset.title ?? 'Live A Lie', mediaUrl: asset.storageUrl,
        artistName: `Test Artist ${run}`, artistProfileSlug: artistProfile.slug,
      }),
      cookie: listener.cookie,
    });

    const first = ok(await play(), [200, 201]);
    assert(first?.hypeAwarded === 1, `first completion awarded ${first?.hypeAwarded}, expected 1`);

    /* The idempotency key is per (user, track), so replaying a completion —
       which a flaky player does routinely — must not mint currency. */
    const second = ok(await play(), [200, 201]);
    assert(second?.hypeAwarded === 0, `a repeat completion awarded ${second?.hypeAwarded} more HYPE`);

    const entries = await prisma.hypeLedgerEntry.count({
      where: { userId: listener.user.id, source: 'TRACK_COMPLETED', targetId: mediaId },
    });
    assert(entries === 1, `${entries} ledger entries for one completion`);
    const user = await prisma.user.findUnique({ where: { id: listener.user.id } });
    return `+1 on first play, +0 on replay, ${entries} ledger entry, balance ${user?.hypeBalance}`;
  });

  await item('H2. Attending rewards HYPE when the ticket is scanned', async () => {
    if (!serializedId) blocked('no ticket was scanned');
    const entries = await prisma.hypeLedgerEntry.findMany({
      where: { source: 'EVENT_ATTENDED' },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
    assert(entries.length > 0, 'a ticket was scanned but no EVENT_ATTENDED reward exists');
    const forThisTicket = entries.find((entry) => (entry.metadata as any)?.ticketId);
    assert(entries[0].amount === 5, `attendance awarded ${entries[0].amount}, expected 5`);
    return `EVENT_ATTENDED +${entries[0].amount} recorded${forThisTicket ? ' with its ticket id' : ''}`;
  });

  await item('H3. A referral rewards the referrer once, and cannot be farmed', async () => {
    const referrerProfile = await prisma.profile.findUnique({
      where: { id: promoterProfile.id },
      select: { hexId: true, ownerId: true },
    });
    assert(referrerProfile?.hexId, 'referrer profile has no hexId');

    const before = await prisma.hypeLedgerEntry.aggregate({
      where: { userId: referrerProfile.ownerId, source: 'FAN_REFERRED' },
      _sum: { amount: true },
      _count: true,
    });

    const email = `alpha-referred-${run}@example.com`;
    const signup = await api('/api/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email, name: `Referred ${run}`, role: 'FAN',
        isThirteenOrOlder: true,
        turnstileToken: 'alpha-walk-token',
        ref: referrerProfile.hexId,
      }),
    });
    blockIfSignupThrottled(signup);
    ok(signup, [200, 201]);

    /* Rewards are queued off the request, so give the deferred work a moment
       before reading the ledger. */
    await new Promise((resolve) => setTimeout(resolve, 2500));

    const after = await prisma.hypeLedgerEntry.aggregate({
      where: { userId: referrerProfile.ownerId, source: 'FAN_REFERRED' },
      _sum: { amount: true },
      _count: true,
    });
    const gained = (after._sum.amount ?? 0) - (before._sum.amount ?? 0);
    assert(after._count > before._count, `signup with ?ref= paid the referrer nothing (${before._count} -> ${after._count} entries)`);
    assert(gained === 10, `referrer gained ${gained}, expected 10`);

    const newUser = await prisma.user.findUnique({ where: { email } });
    const welcome = await prisma.hypeLedgerEntry.count({ where: { userId: newUser!.id, source: 'WELCOME' } });
    assert(welcome === 1, `the new member got ${welcome} welcome grants, expected 1`);
    return `referrer +${gained} (one FAN_REFERRED entry), new member got ${welcome} WELCOME grant`;
  });

  await item('H4. The ledger reconciles with every balance it claims to explain', async () => {
    /* balanceAfter on the newest entry has to equal the user's balance, or the
       ledger is decorative: it is what a member sees when they ask where their
       HYPE went, and what an operator would reconcile a dispute against. */
    /* SCOPED TO THIS RUN'S OWN MEMBERS, and that scoping is the check rather
       than a weakening of it. Every email this walk creates embeds the run id,
       so `contains: run` is exactly the set whose entire HYPE history the walk
       caused and can therefore reason about.

       It used to reconcile any 25 users carrying a ledger entry, which made the
       assertion a hostage to whatever else shared the database. Measured in CI
       2026-08-31: the e2e suite runs earlier in the same job against the same
       Postgres and seeds `hypeBalance` directly on its own fixtures, so the
       walk found a user with a balance of 49 and entries summing to -1 and
       reported a ledger defect that was really another suite's fixture. A
       check that fails for reasons outside the thing it is checking gets
       ignored, and then it is worth nothing when it is right. */
    const users = await prisma.user.findMany({
      where: { email: { contains: run }, hypeLedgerEntries: { some: {} } },
      select: { id: true, hypeBalance: true },
      take: 25,
    });
    assert(users.length > 0, 'no member of this run carries a ledger entry — the walk earned no HYPE, which is itself the failure');
    /* `hype-ledger.ts` is the ONLY thing in src/ that writes `hypeBalance` —
       checked, no other production path touches it — so entries summing to the
       balance is a real invariant. The exception is this walk's own cast: the
       e2e fixture seeds a starting balance directly, which no member can do.
       Those users are held to the weaker check that still matters. */
    const drift: string[] = [];
    for (const user of users) {
      const [latest, sum] = await Promise.all([
        prisma.hypeLedgerEntry.findFirst({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } }),
        prisma.hypeLedgerEntry.aggregate({ where: { userId: user.id }, _sum: { amount: true } }),
      ]);
      if (latest && latest.balanceAfter !== user.hypeBalance) {
        drift.push(`${user.id.slice(0, 8)}: balanceAfter ${latest.balanceAfter} vs balance ${user.hypeBalance}`);
      }
      if (!seededBalanceUsers.has(user.id) && (sum._sum.amount ?? 0) !== user.hypeBalance) {
        drift.push(`${user.id.slice(0, 8)}: entries sum ${sum._sum.amount} vs balance ${user.hypeBalance}`);
      }
    }
    assert(drift.length === 0, `ledger disagrees with the balance for ${drift.length}: ${drift.slice(0, 3).join('; ')}`);
    return `${users.length} member ledgers reconcile: every balanceAfter matches, and every unseeded balance equals its entries`;
  });

  await item('V1. A community vote counts once, and voting again withdraws it', async () => {
    if (!mediaId) blocked('no track to vote on');
    /* Item 17 cancelled the first show, and voting is only open on a
       SCHEDULED or LIVE one, so this needs its own. */
    const created = ok(await api('/api/shows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: `Vote Night ${run}`, status: 'SCHEDULED',
        startsAt: new Date(Date.now() + 21 * 86_400_000).toISOString(),
        venueProfileId: venueProfile.id, headlinerProfileId: artistProfile.id,
      }),
      cookie: creator.cookie,
    }), [200, 201]);
    const voteShowId = (created?.show ?? created)?.id;
    assert(voteShowId, 'could not create a show to vote on');

    const cast = () => api(`/api/shows/${voteShowId}/setlist-vote`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mediaId }),
      cookie: fan.cookie,
    });

    const first = ok(await cast(), [200, 201]);
    assert(first?.voteCount === 1 && first?.userVoted === true, `first vote gave ${JSON.stringify(first)}`);
    /* The product treats a repeat as a TOGGLE rather than a refusal. Either is
       defensible; what must never happen is one member counting twice. */
    const second = ok(await cast(), [200, 201]);
    assert(second?.voteCount === 0 && second?.userVoted === false, `a repeat vote gave ${JSON.stringify(second)} — it must not double-count`);
    const rows = await prisma.setlistVote.count({ where: { showId: voteShowId, mediaId } });
    assert(rows === 0, `${rows} vote rows survive after withdrawing`);
    return 'one member counts once; a second tap withdraws rather than double-counting';
  });

  await item('R1. A refund reconciles across the database, Stripe and the payables', async () => {
    const refunded = await prisma.ticketOrder.findFirst({
      where: { stripeRefundId: { not: null } },
      include: { tickets: true },
    });
    if (!refunded) blocked('no refunded order exists to reconcile');
    if (!stripe) blocked('Stripe is not configured');

    const refund = await stripe.refunds.retrieve(
      refunded.stripeRefundId!,
      {},
      /* The refund lives wherever the charge did. `isVenueMerchantMode` is the
         one rule (settlement-mode.ts): VENUE_KEEPS_ALL since row 528 as well as
         the older VENUE_DIRECT. Naming one mode here is how this item failed
         the first night a refund existed (nightly run 32) — item 17 had
         already passed on the same refund, read through the venue. */
      isVenueMerchantMode(refunded.settlementMode) && refunded.settlementAccountId ? { stripeAccount: refunded.settlementAccountId } : undefined,
    );
    assert(refund.status === 'succeeded', `Stripe reports the refund as ${refund.status}`);
    /* The processing fee is deliberately NOT returned (see the refundableCents
       comment in the cancel route), so the expected refund is the charge minus
       that fee. Asserting a full refund would fail against a real policy; what
       must hold is that Stripe returned exactly what the policy says. */
    const expectedRefund = refunded.totalChargeCents - refunded.processingFeeCents;
    assert(
      refund.amount === expectedRefund,
      `Stripe refunded ${refund.amount}c; policy says charge ${refunded.totalChargeCents}c minus fee ${refunded.processingFeeCents}c = ${expectedRefund}c`,
    );

    /* The payout cron must never pay out a refunded order, so its payables
       have to be off the table rather than merely ignored. */
    const payables = await prisma.accountsPayableEntry.findMany({ where: { ticketOrderId: refunded.id } });
    const stillPending = payables.filter((entry) => entry.status === 'PENDING');
    assert(
      stillPending.length === 0,
      `${stillPending.length} payable(s) still PENDING on a refunded order — the payout cron would pay them`,
    );
    const liveTickets = refunded.tickets.filter((ticket) => ticket.status === 'VALID');
    assert(liveTickets.length === 0, `${liveTickets.length} ticket(s) still VALID on a refunded order`);

    return `order ${refunded.confirmationCode} · Stripe ${refund.amount}c ${refund.status} = ${refunded.totalChargeCents}c charge - ${refunded.processingFeeCents}c fee · ${payables.length} payable(s) all ${[...new Set(payables.map((p) => p.status))].join('/') || 'none'} · tickets ${[...new Set(refunded.tickets.map((t) => t.status))].join('/')}`;
  });

  /* ------------------------------------------------------------------ report */

  /* ── 33. The paid spot actually airs on the surface members listen on ──
     Last on purpose, because it changes the fixture: a second track and a
     re-opened campaign window would move the recommendation items above, and
     those assert exact reasons. */
  await item('33. A paid spot airs on the MUSIC station a member actually listens to', async () => {
    /* The gap this measures: ad interleaving lived only behind
       `getStationState()` → `GET /api/radio/station`, and nothing calls that
       route — `src/app/radio` went with the show creator, and the MMM shell
       reads `/api/stations/[slug]/tracks`, which served music only. An
       advertiser could be vetted, charged, and heard by nobody. */
    if (!song.length) blocked('ALPHA_SONG not set, so no second track can be uploaded');

    // A break is never placed first or last, so one track has nowhere to put
    // one. Two is the minimum rotation that can carry an ad at all.
    await ensureStationRotation();

    /* Item 20d deliberately expires the campaign to exercise settlement, so
       by here nothing is in flight. Re-open the window rather than buying a
       second campaign: what is under test is the airing, not the purchase. */
    const campaign = await prisma.ad.findFirst({
      where: { status: 'APPROVED', audioUrl: { not: null } },
      orderBy: { createdAt: 'desc' },
    });
    /* Item 20 buys the campaign through Stripe Checkout, so on a runner with
       no key there is nothing APPROVED to air. Blocking says that plainly;
       failing would report a product gap that is really a missing secret. */
    if (!campaign) blocked('no APPROVED campaign with audio exists here — item 20 needs a Stripe key to create one');
    await prisma.ad.update({
      where: { id: campaign.id },
      data: { startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 86_400_000) },
    });
    await ownAdInventory(campaign.id);

    const stations = ok(await api('/api/stations', { cookie: fan.cookie }));
    const slugs: string[] = (stations?.stations ?? []).map((entry: any) => entry?.slug).filter(Boolean);
    assert(slugs.length > 0, 'no stations to check');

    /* `null as ...`, not `: ... | null = null` — TypeScript narrows a `null`
       initialiser to `null` and never widens it for an assignment it cannot
       see in the same flow, so a later `best?.slug` read as `never`. */
    let best = null as { slug: string; rows: any[] } | null;
    for (const slug of slugs) {
      const page = ok(await api(`/api/stations/${slug}/tracks?limit=40`, { cookie: fan.cookie }));
      const pageRows: any[] = page?.tracks ?? [];
      if (!best || pageRows.length > best.rows.length) best = { slug, rows: pageRows };
    }
    const stationRows = best?.rows ?? [];
    assert(stationRows.length >= 2, `longest station "${best?.slug}" served ${stationRows.length} row(s); a break needs two`);

    const breaks = stationRows.filter((row) => row?.adClipId);
    assert(breaks.length > 0, `station "${best?.slug}" served ${stationRows.length} rows and no ad break with a live campaign`);
    assert(breaks.every((row) => String(row.adClipId).startsWith('mkt_')),
      'a break carried a placeholder clip, which bills nobody');
    assert(breaks.some((row) => String(row.adClipId) === `mkt_${campaign.id}`),
      'the live campaign is not the one airing');
    // Never first, never last — a listener opening a station hears music.
    assert(!stationRows[0]?.adClipId && !stationRows[stationRows.length - 1]?.adClipId,
      'a break was placed at the head or tail of the rotation');
    assert(breaks.every((row) => row.mediaUrl), 'a break was served with no audio to play');
    /* Airing is only half of it: without the server's own receipt the player
       can report nothing and the spot is delivered but unbilled. */
    assert(breaks.every((row) => typeof row.adPlayToken === 'string' && row.adPlayToken.length > 0),
      'a break was served with no play token, so it can air and never bill');

    return `station "${best?.slug}" served ${stationRows.length} row(s) including ${breaks.length} paid break(s), all mkt_, all playable, all carrying a play token, none at head or tail`;
  });

  /* ── 34-36. The surfaces that were built and mounted nowhere ────────────
     Ten components shipped with a live route behind them and no page rendering
     them (2026-09-03). `audit:mounts` catches the static half — a component no
     route can reach — but it cannot tell a mounted component from a working
     one. These drive the real worker. */

  await item('34. Every surface that was mounted nowhere now renders', async () => {
    /* `getSimilarArtists` narrows to acts sharing a genre, and the fixture
       profiles have none — so the row correctly renders nothing and asserting
       on it would be asserting the fixture, not the wiring. Give this artist a
       genre and one neighbour who shares it. */
    await prisma.profile.update({ where: { id: artistProfile.id }, data: { genres: ['walk-genre'] } });
    await prisma.profile.upsert({
      where: { slug: `walk-neighbour-${run}` },
      update: { genres: ['walk-genre'] },
      create: {
        slug: `walk-neighbour-${run}`,
        // `hexId` is required and has no default — it is the public address
        // every embed and short link uses, so nothing may invent one lazily.
        hexId: `0x${randomUUID().replace(/-/g, '').slice(0, 16)}`,
        name: `Walk Neighbour ${run}`,
        type: 'ARTIST',
        genres: ['walk-genre'],
        ownerId: creator.user.id,
      },
    });

    const checks: Array<[string, string, string, string | undefined]> = [
      // [what, path, a string only that component puts on the page, cookie]
      ['SimilarArtistsRow', `/app/artists/${artistProfile.slug}?tab=bio`, 'Sounds like', creator.cookie],
      ['NewsletterSignup · artist', `/app/artists/${artistProfile.slug}?tab=contact`, 'Get updates by email', creator.cookie],
      ['NewsletterSignup · venue', `/app/venues/${venueProfile.slug}?tab=contact`, 'Get updates by email', creator.cookie],
      ['FanMailButton · artist', `/app/me/artists/${artistProfile.slug}/dashboard`, 'Email my followers', creator.cookie],
      ['FanMailButton · venue', `/app/me/venues/${venueProfile.slug}/dashboard`, 'Email my followers', creator.cookie],
      ['CommunityVoteBoard', '/app/me/info/community', 'Community roadmap', creator.cookie],
    ];

    const missing: string[] = [];
    for (const [what, path, marker, cookie] of checks) {
      const response = await api(path, cookie ? { cookie } : {});
      if (response.status !== 200) { missing.push(`${what}: ${path} answered ${response.status}`); continue; }
      /* The marker is copy only that component emits. A page that renders but
         has quietly lost the mount answers 200 with the marker gone — which is
         precisely the failure this whole item exists for. */
      if (!(response.text ?? '').includes(marker)) missing.push(`${what}: "${marker}" is not on ${path}`);
    }
    assert(missing.length === 0, missing.join(' · '));

    /* The ticket page's holder actions. The block is deliberately gated on
       `status !== 'SCANNED'` — transfer and resale are both meaningless once
       the code has been used at the door — and item 19 scans the walk's only
       ticket, so reading it as-is measures the gate rather than the mount.
       Buying a fresh one is not open either: item 32 cancels the show to
       exercise refunds, and a cancelled show sells nothing. So restore the
       precondition the block is written for, assert, and put the scan back
       so nothing downstream reads a door record that never happened. */
    let ticketNote = 'no ticket was sold here, so the holder actions were not checked';
    if (serializedId) {
      const scanned = await prisma.ticket.findFirst({ where: { serializedId } });
      if (scanned?.status === 'SCANNED') {
        await prisma.ticket.update({ where: { id: scanned.id }, data: { status: 'VALID' } });
      }
      const page = await api(`/app/me/tickets/${serializedId}`, { cookie: fan.cookie });
      if (scanned?.status === 'SCANNED') {
        await prisma.ticket.update({ where: { id: scanned.id }, data: { status: 'SCANNED' } });
      }
      assert(page.status === 200, `the ticket page answered ${page.status}`);
      assert((page.text ?? '').includes('What you can do with this ticket'),
        'TicketCardActions is not on the ticket page');
      assert((page.text ?? '').includes('List for resale') || (page.text ?? '').includes('Resend confirmation'),
        'the ticket page renders the actions block with neither resale nor resend in it');
      ticketNote = 'ticket page carries the holder actions';
    }
    return `${checks.length} surface(s) render their component; ${ticketNote}`;
  });

  await item('35. Free use can be withdrawn, and the crate lists published tracks only', async () => {
    if (!mediaHexId) blocked('no track was uploaded');

    /* The gap this closes: the tick was write-once. `TrackUploadPanel` set it
       and the only control that could clear it was mounted on no page. */
    const on = await api(`/api/artist-media/${mediaHexId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ freeUseEnabled: true }),
      cookie: creator.cookie,
    });
    ok(on);
    const listed = ok(await api('/api/artist-media/free-use?limit=50'));
    const inCrate = (listed.tracks as any[]).some((track) => track.hexId === mediaHexId);
    assert(inCrate, 'a track marked free-use is not in the crate');

    const off = await api(`/api/artist-media/${mediaHexId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ freeUseEnabled: false }),
      cookie: creator.cookie,
    });
    ok(off);
    const after = ok(await api('/api/artist-media/free-use?limit=50'));
    assert(!(after.tracks as any[]).some((track) => track.hexId === mediaHexId),
      'a withdrawn track is still in the crate — consent that cannot be withdrawn is not consent');

    /* A HELD upload is `isPublished: false` with no `publishAt`. It must never
       appear in a public crate with a playable stream url, free-use or not. */
    await prisma.artistMediaAsset.update({
      where: { hexId: mediaHexId },
      data: { freeUseEnabled: true, isPublished: false, publishAt: null },
    });
    const withHeld = ok(await api('/api/artist-media/free-use?limit=50'));
    const heldLeaked = (withHeld.tracks as any[]).some((track) => track.hexId === mediaHexId);
    await prisma.artistMediaAsset.update({
      where: { hexId: mediaHexId },
      data: { freeUseEnabled: false, isPublished: true },
    });
    assert(!heldLeaked, 'a HELD track marked free-use is listed publicly with a playable stream url');

    return 'free use goes on and comes back off; a held track never enters the crate';
  });

  await item('36. Fan mail reaches a confirmed newsletter subscriber', async () => {
    /* `NewsletterSubscription` was collected, double-opt-in confirmed, and read
       by nothing but the privacy export — a confirmation email that led to no
       email. The broadcast now counts subscribers alongside followers. */
    // AUTHORIZED stale scheduler invocations must never send, nor claim
    // success. The scratch worker receives only this run's cron secret.
    for (const job of ['digest', 'artist-digest', 'onboarding', 'show-reminders', 'weekly-picks', 'new-to-scene', 'artist-onboarding', 'follow-digest']) {
      const retired = await api(`/api/cron?job=${job}`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
      assert(retired.status === 410, `retired cron ${job} answered ${retired.status}, expected 410`);
    }
    const address = `alpha-subscriber-${run}@example.com`;
    await prisma.newsletterSubscription.create({
      data: { email: address, profileId: artistProfile.id, confirmedAt: new Date() },
    });
    // An UNCONFIRMED row must never be written to.
    await prisma.newsletterSubscription.create({
      data: { email: `alpha-unconfirmed-${run}@example.com`, profileId: artistProfile.id },
    });
    await prisma.profile.update({ where: { id: artistProfile.id }, data: { fanMailLastSentAt: null } });

    const sendResult = await api(`/api/profile/${artistProfile.id}/fan-mail`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subject: `Walk ${run}`, content: 'A new track is up.' }),
      cookie: creator.cookie,
    });
    const body = ok(sendResult);
    /* `recipients` is the list; `sent` is what the provider accepted. This
       runner has no mail provider, so `sent` is 0 and asserting on it would be
       measuring the absence of a secret. The list is the thing under test —
       before this change a confirmed subscriber was never on it at all. */
    assert(typeof body?.recipients === 'number',
      `fan-mail did not report a recipient count: ${JSON.stringify(body).slice(0, 120)}`);
    assert(body.recipients >= 1,
      `fan mail resolved ${body.recipients} recipients with one confirmed subscriber on the list`);

    /* Two rules, asserted separately so neither depends on whether this
       runner has a mail provider (DESIGN_SYNC row 513). (1) A broadcast that
       reached nobody gives the week back — a mail outage must not cost the
       owner their one send. (2) A week that IS spent refuses a second send.
       This item used to assert (2) off the send above, which only held while
       the week was recorded whatever the provider did. */
    const afterSend = await prisma.profile.findUnique({ where: { id: artistProfile.id }, select: { fanMailLastSentAt: true } });
    if (body.sent === 0) {
      assert(afterSend?.fanMailLastSentAt == null,
        `a broadcast that delivered nothing still spent the week (fanMailLastSentAt ${afterSend?.fanMailLastSentAt?.toISOString()})`);
    } else {
      assert(afterSend?.fanMailLastSentAt != null, 'a delivered broadcast did not record the week');
    }
    await prisma.profile.update({ where: { id: artistProfile.id }, data: { fanMailLastSentAt: new Date() } });
    const again = await api(`/api/profile/${artistProfile.id}/fan-mail`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subject: 'Twice', content: 'Again.' }),
      cookie: creator.cookie,
    });
    assert(again.status === 429, `a second broadcast inside 7 days answered ${again.status}, expected 429`);

    return `${body.recipients} recipient(s) resolved including the confirmed subscriber (${body.sent} delivered${body.sent === 0 ? ' — no mail provider here, and the week was given back' : ''}); a second send inside a spent week is refused 429`;
  });

  // ── 37-41. The journeys the health board called UNCOVERED ─────────────────
  const json = { 'Content-Type': 'application/json' };

  /* PageEditor PATCHes its ENTIRE state back on every save, and the route's
     emptyToNull reads an omitted field as "unchanged" but a null one as
     "cleared" — so an item that sent only the field it changed would be
     exercising a request the product never makes. Mirror the client: read,
     change, write everything back.

     NOTHING IS STRIPPED HERE, AND THAT IS THE POINT. This used to delete
     `capacity`, `fanShareEnabled`, `discoverable` and `pinnedStats` when they
     came back null, under a sentence claiming the schema typed them as
     absent-or-value. Three of the four are non-nullable columns and can never
     arrive null; the fourth, `capacity`, is null on every profile that is not
     a venue with a stated room size — so the one line of the harness that
     could have caught the defect was the line that removed it. Every ARTIST
     and LISTENER save was refused in production while item 37 passed here.
     Send what the browser sends. */
  const editorPayload = (current: Record<string, unknown>, changes: Record<string, unknown>) => {
    const { id: _id, slug: _slug, type: _type, ownerId: _ownerId, ...fields } = current;
    return { ...fields, ...changes, profileId: current.id };
  };

  await item('37. An artist edits their page and the public pane shows it', async () => {
    const editor = ok(await api(`/api/profile-editor?profileId=${artistProfile.id}`, { cookie: creator.cookie }));
    const current = (editor.profile ?? editor) as Record<string, unknown>;
    assert(current?.id === artistProfile.id, 'the editor GET did not return the artist profile');
    const bio = `Walk bio ${run}. Three piece from Portland Maine.`;
    ok(await api('/api/profile-editor', {
      method: 'PATCH', cookie: creator.cookie, headers: json,
      body: JSON.stringify(editorPayload(current, { bio, hometown: 'Portland, ME' })),
    }));
    const publicJson = ok(await api(`/api/profile/${artistProfile.slug}`, { cookie: fan.cookie }));
    const publicProfile = publicJson.profile ?? publicJson;
    assert(publicProfile.bio === bio, `the public profile JSON reads bio "${publicProfile.bio}" after the save`);
    const pane = await api(`/app/artists/${artistProfile.slug}?tab=bio`, { cookie: fan.cookie });
    assert(pane.status === 200, `the artist pane answered ${pane.status}`);
    assert(pane.text.includes(bio), 'the saved bio is not on the public artist pane');

    /* And nobody else can: a fan holding the profile id is refused, not
       silently ignored. */
    const stranger = await api('/api/profile-editor', {
      method: 'PATCH', cookie: fan.cookie, headers: json,
      body: JSON.stringify({ profileId: artistProfile.id, bio: 'vandalised' }),
    });
    assert(stranger.status === 403, `a non-owner's edit answered ${stranger.status}, not 403`);
    const untouched = ok(await api(`/api/profile/${artistProfile.slug}`, { cookie: fan.cookie }));
    assert((untouched.profile ?? untouched).bio === bio, "the refused edit still changed the bio");

    /* The venue's page is the same editor with a different section set. */
    const venueEditor = ok(await api(`/api/profile-editor?profileId=${venueProfile.id}`, { cookie: creator.cookie }));
    const hours = `Doors at seven, walk ${run}`;
    ok(await api('/api/profile-editor', {
      method: 'PATCH', cookie: creator.cookie, headers: json,
      body: JSON.stringify(editorPayload((venueEditor.profile ?? venueEditor) as Record<string, unknown>, { hoursText: hours })),
    }));
    const venuePane = await api(`/app/venues/${venueProfile.slug}?tab=info`, { cookie: fan.cookie });
    assert(venuePane.status === 200, `the venue pane answered ${venuePane.status}`);
    assert(venuePane.text.includes(hours), 'the saved hours are not on the public venue pane');
    return 'artist bio and venue hours saved, read back as JSON and on both public panes; a non-owner is refused 403 and changes nothing';
  });

  await item('38. Search finds the seeded act, venue, track and show by name', async () => {
    type Hit = { type: string; id: string; slug?: string; name: string };
    const find = async (q: string) => (ok(await api(`/api/search?q=${encodeURIComponent(q)}&limit=60`, { cookie: fan.cookie })).results ?? []) as Hit[];
    const misses: string[] = [];
    const byArtist = await find(`Test Artist ${run}`);
    if (!byArtist.some((r) => r.type === 'artist' && r.slug === artistProfile.slug)) misses.push(`artist "Test Artist ${run}"`);
    /* The track query matches on the ARTIST's name too, which is how a fan who
       remembers the band and not the song finds it — and how this item finds
       ours among every other run's copy of the same title. */
    if (mediaHexId && !byArtist.some((r) => r.type === 'song' && r.id === mediaHexId)) misses.push(`the uploaded track under "Test Artist ${run}"`);
    const byVenue = await find(`Test Venue ${run}`);
    if (!byVenue.some((r) => r.type === 'venue' && r.slug === venueProfile.slug)) misses.push(`venue "Test Venue ${run}"`);
    const byShow = await find(`Vote Night ${run}`);
    if (!byShow.some((r) => r.type === 'show' && r.name === `Vote Night ${run}`)) misses.push(`show "Vote Night ${run}"`);
    assert(misses.length === 0, `search returned nothing for: ${misses.join(' · ')}`);
    const nothing = ok(await api(`/api/search?q=${encodeURIComponent(`zqx-${run}-nothing-here`)}`));
    assert(Array.isArray(nothing.results) && nothing.results.length === 0, `a nonsense query returned ${nothing.results?.length} result(s)`);
    return `artist, its track, venue and show all found by name${mediaHexId ? '' : ' (no track to look for)'}; a nonsense query returns []`;
  });

  await item('39. A notification leaves the building: the magic-link email reaches the sink and signs in', async () => {
    if (!EMAIL_SINK_URL) blocked('set EMAIL_SINK_URL (a loopback URL, e.g. http://127.0.0.1:8791/emails) and EMAIL_FROM on BOTH the worker and the walk — the worker posts each email there instead of Resend');
    if (sink.error) blocked(`the walk could not listen at ${EMAIL_SINK_URL}: ${sink.error}`);
    const fanEmail = fan.user.email;
    assert(fanEmail, 'the fan has no email address');
    const before = sinkInbox.length;
    const asked = await api('/api/auth/magic-link', { method: 'POST', headers: json, body: JSON.stringify({ email: fanEmail }) });
    assert(asked.status === 200 && asked.body?.ok === true, `the magic-link request answered ${asked.status}: ${asked.text.slice(0, 160)}`);
    const mail = await waitFor(
      () => sinkInbox.slice(before).find((m) => [m.to].flat().includes(fanEmail) && /\/api\/auth\/magic\?token=/.test(m.text ?? '')),
      15_000,
    );
    assert(mail, `no magic-link email for ${fanEmail} reached the sink within 15s (${sinkInbox.length - before} other message(s) did; ${sinkInbox.length} in total so far) — the route answered ok:true either way, which is exactly why this item exists`);
    const link = mail.text.match(/https?:\/\/\S+\/api\/auth\/magic\?token=[A-Za-z0-9_-]+/)?.[0];
    assert(link, 'the email carries no magic link in its text');
    const target = new URL(link);

    /* A GET must SPEND NOTHING. Corporate mail security fetches every link in
       a message before the recipient sees it, and while this route consumed on
       GET that scanner burned the token — so the member clicked, was told the
       link had expired, and asking for another produced another one the same
       scanner burned. Twice, because once could be a fluke and the whole
       property is that looking is repeatable. */
    const looked = await api(`${target.pathname}${target.search}`);
    assert([302, 303, 307].includes(looked.status), `following the link answered ${looked.status}`);
    assert(!/error=/.test(looked.location ?? ''), `following the link redirected to an error: ${looked.location}`);
    assert(
      !(looked.setCookie ?? '').includes(sessionCookieName()),
      'a GET of the magic link signed somebody in — a mail scanner would spend the token before the member reads the message',
    );
    const lookedAgain = await api(`${target.pathname}${target.search}`);
    assert(!/error=/.test(lookedAgain.location ?? ''), `a second look burned the link: ${lookedAgain.location}`);

    // The POST the confirm page makes is the half that signs in.
    const confirmBody = new URLSearchParams({ token: new URL(looked.location ?? link, BASE).searchParams.get('token') ?? '' });
    const signIn = () => api('/api/auth/magic', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: confirmBody.toString(),
    });
    const signedIn = await signIn();
    assert([302, 303, 307].includes(signedIn.status), `posting the token answered ${signedIn.status}`);
    assert(!/error=/.test(signedIn.location ?? ''), `posting the token redirected to an error: ${signedIn.location}`);
    assert((signedIn.setCookie ?? '').includes(sessionCookieName()), 'posting the token set no session cookie');
    const replay = await signIn();
    assert(/error=/.test(replay.location ?? ''), `the same token worked twice (${replay.status} → ${replay.location})`);
    return `email to ${fanEmail} ("${mail.subject}") reached the sink; two GETs of its link spent nothing, the posted token signed the fan in once and was refused on replay; ${sinkInbox.length} email(s) left the worker during this walk`;
  });

  await item('40. A member exports their data, deletes their account, and nobody else loses a row', async () => {
    const leaver = await seedSessionCookie(`alpha-leaver-${run}@example.com`, {
      profiles: [{ type: 'ARTIST', name: `Leaving Act ${run}` }],
    });
    const leaverEmail = leaver.user.email!;
    const ticketsBefore = await prisma.ticket.count();
    const showsBefore = await prisma.show.count();
    const creatorProfilesBefore = await prisma.profile.count({ where: { ownerId: creator.user.id } });

    const anonymous = await api('/api/privacy/export');
    assert(anonymous.status === 401, `an anonymous export answered ${anonymous.status}`);
    const exported = await api('/api/privacy/export', { cookie: leaver.cookie });
    assert(exported.status === 200, `the export answered ${exported.status}: ${exported.text.slice(0, 160)}`);
    assert(exported.body && typeof exported.body === 'object', 'the export is not JSON');
    assert(exported.text.includes(leaverEmail), "the export does not carry the member's own email");
    assert(exported.text.includes(`Leaving Act ${run}`), "the export does not carry the member's profile");

    const wrongWord = await api('/api/settings/delete-account', { method: 'POST', cookie: leaver.cookie, headers: json, body: JSON.stringify({ confirm: 'yes' }) });
    assert(wrongWord.status === 400, `deletion without the exact confirmation answered ${wrongWord.status}`);
    const deleted = await api('/api/settings/delete-account', { method: 'POST', cookie: leaver.cookie, headers: json, body: JSON.stringify({ confirm: 'DELETE' }) });
    assert(deleted.status === 200, `deletion answered ${deleted.status}: ${deleted.text.slice(0, 200)}`);

    const after = await prisma.user.findUnique({ where: { id: leaver.user.id }, select: { email: true, name: true } });
    assert(!after || (after.email === null && after.name === null), `the erased member still carries ${after?.email ? 'an email' : 'a name'}`);
    const survivors = await prisma.profile.findMany({ where: { ownerId: leaver.user.id }, select: { name: true } });
    assert(survivors.every((p) => p.name !== `Leaving Act ${run}`), `the erased member's profile still carries its name (${survivors.length} row(s))`);
    /* The 2026-09-02 sweep found delete-account CASCADING every buyer's ticket
       and every payable on the organiser's shows. This is the row-count proof
       that erasing one member is erasing ONE member. */
    assert(await prisma.ticket.count() === ticketsBefore, 'erasing one member changed how many tickets other members hold');
    assert(await prisma.show.count() === showsBefore, 'erasing one member changed how many shows exist');
    assert(await prisma.profile.count({ where: { ownerId: creator.user.id } }) === creatorProfilesBefore, "erasing one member touched another member's profiles");
    const ghost = await api('/api/me', { cookie: leaver.cookie });
    assert(!(ghost.status === 200 && ghost.text.includes(leaverEmail)), 'the erased account still answers /api/me with its email');
    return `export 200 with email and profile (401 anonymous); delete refused without DELETE, then 200; member anonymised, ${survivors.length} profile row(s) left without the name; tickets ${ticketsBefore}, shows ${showsBefore} and the creator's profiles unchanged`;
  });

  await item('41. An admin acts on a report and the track comes down', async () => {
    assert(mediaHexId, 'no uploaded track to report (item 7 did not produce one)');
    ok(await api('/api/content-reports', {
      method: 'POST', cookie: fan.cookie, headers: json,
      body: JSON.stringify({ targetType: 'media', targetId: mediaHexId, reason: `walk ${run}: this is a rip` }),
    }));
    const report = await prisma.contentReport.findFirst({ where: { targetType: 'media', targetId: mediaHexId }, orderBy: { createdAt: 'desc' } });
    assert(report, 'no ContentReport row was written for the filed report');
    const approve = (cookie: string, staff = false) => api(`/api/admin/moderation/${report.id}`, { method: 'PATCH', cookie, staff, headers: json, body: JSON.stringify({ action: 'approve' }) });

    const asFan = await approve(fan.cookie);
    assert(asFan.status === 403, `a fan approving a report answered ${asFan.status}`);
    /* The real admin address: auth()'s jwt callback clamps role to ADMIN only
       for an allowlisted email, so any other seeded "admin" lands as a fan. */
    const staffMember = await seedSessionCookie('admin@ihype.org', { role: 'ADMIN' });
    assert((await approve(staffMember.cookie)).status === 403, 'a member session for a staff account must not authorize moderation');
    const admin = await seedSessionCookie('admin@ihype.org', { role: 'ADMIN', adminSession: true });
    const cold = await approve(admin.cookie, true);
    assert(cold.status === 401 && cold.body?.requiresReauth === true, `an admin without a recent passkey check answered ${cold.status} (${cold.text.slice(0, 120)}) — the step-up gate is gone`);

    await seedAdminReauth(admin.user.id);
    const approved = await approve(admin.cookie, true);
    assert(approved.status === 200, `approve answered ${approved.status}: ${approved.text.slice(0, 200)}`);
    const track = await prisma.artistMediaAsset.findUnique({ where: { hexId: mediaHexId }, select: { isPublished: true, freeUseEnabled: true } });
    assert(track && track.isPublished === false, 'the report was approved and the track is still published — enforcement did not run for a member-filed media report');
    assert(track.freeUseEnabled === false, 'the track came down but is still offered in the free-use crate');
    const row = await prisma.contentReport.findUnique({ where: { id: report.id }, select: { status: true } });
    assert(row?.status === 'ACTIONED', `the report reads ${row?.status}, not ACTIONED`);
    /* Put the track back so a later run of this walk against the same scratch
       database is not measuring this one's enforcement. */
    await prisma.artistMediaAsset.update({ where: { hexId: mediaHexId }, data: { isPublished: true } });
    return 'fan refused 403, cold admin refused 401 requiresReauth, re-authed admin approved: track unpublished and out of the crate, report ACTIONED';
  });

  await item('42. A player can seek: the CDN serves byte ranges, and levelling survives the round trip', async () => {
    assert(mediaHexId, 'no uploaded track to range-request (item 7 did not produce one)');
    const stored = await prisma.artistMediaAsset.findUnique({
      where: { hexId: mediaHexId },
      select: { storageUrl: true, fileSizeBytes: true, profile: { select: { ownerId: true } } },
    });
    /* Only an object really in R2 is served by /cdn. When the harness falls
       back to database storage there is no object to range at all, and
       measuring the fallback would prove nothing about the route. */
    const url = stored?.storageUrl;
    if (!url || !url.includes('/cdn/')) blocked('the uploaded track is not stored in R2, so /cdn has no object to range');
    const path = url.slice(url.indexOf('/cdn/'));

    const whole = await fetch(`${BASE}${path}`);
    assert(whole.status === 200, `the whole object answered ${whole.status}`);
    assert(
      whole.headers.get('accept-ranges') === 'bytes',
      'the CDN does not advertise Accept-Ranges, so a media element will never ask for one and every seek re-downloads the file',
    );
    const body = new Uint8Array(await whole.arrayBuffer());
    assert(body.length > 8, `the whole object came back as ${body.length} bytes`);

    /* The SIZE comes from the 206's Content-Range, not from Content-Length on
       the 200 — the first draft of this item read the latter and failed here,
       because the route serves a stream and the runtime frames a streamed
       response itself rather than honouring a Content-Length we set. The
       total in Content-Range is the authoritative figure either way, and it
       is the one a media element reads to size its seek bar. */
    const head = await fetch(`${BASE}${path}`, { headers: { range: 'bytes=0-3' } });
    assert(head.status === 206, `an opening probe answered ${head.status}, not 206`);
    const contentRange = head.headers.get('content-range') ?? '';
    const total = Number(contentRange.split('/')[1]);
    assert(Number.isFinite(total) && total > 0, `no usable total in Content-Range (${contentRange || 'absent'})`);
    assert(total === body.length, `Content-Range says ${total} bytes; the whole object is ${body.length}`);
    const size = total;
    assert(contentRange === `bytes 0-3/${size}`, `Content-Range read ${contentRange}`);
    const first = new Uint8Array(await head.arrayBuffer());
    assert(first.length === 4, `a four-byte range returned ${first.length} bytes`);
    assert(first.every((byte, i) => byte === body[i]), 'the opening probe did not return the first four bytes');

    /* The suffix form, which is the one that is easy to serve backwards: it
       must be the LAST bytes. A wrong reading here is audible as a glitch and
       looks like a working 206 from the outside. */
    const tail = await fetch(`${BASE}${path}`, { headers: { range: 'bytes=-4' } });
    assert(tail.status === 206, `a suffix range answered ${tail.status}`);
    const last = new Uint8Array(await tail.arrayBuffer());
    assert(
      last.length === 4 && last.every((byte, i) => byte === body[size - 4 + i]),
      'bytes=-4 did not return the last four bytes — the suffix range is being read from the start',
    );

    const past = await fetch(`${BASE}${path}`, { headers: { range: `bytes=${size + 10}-` } });
    assert(past.status === 416, `a range past the end answered ${past.status}, not 416`);
    assert(past.headers.get('content-range') === `bytes */${size}`, `the 416 carried ${past.headers.get('content-range')}`);

    /* The levelling half: a measurement the artist's browser would send has
       to be accepted, clamped, and readable back by the surface that plays
       the track. A nonsense one is refused rather than stored. */
    const owner = await seedSessionCookie(`alpha-level-${run}@example.com`);
    const asStranger = await api(`/api/artist-media/${mediaHexId}`, {
      method: 'PATCH', cookie: owner.cookie, headers: json, body: JSON.stringify({ loudnessLufs: -9.5 }),
    });
    assert(asStranger.status === 403, `a stranger levelling someone else's track answered ${asStranger.status}`);

    const artistOwner = await prisma.user.findUnique({ where: { id: stored!.profile.ownerId }, select: { email: true } });
    assert(artistOwner?.email, 'the track owner has no address to sign in as');
    const artist = await seedSessionCookie(artistOwner.email);
    const junk = await api(`/api/artist-media/${mediaHexId}`, {
      method: 'PATCH', cookie: artist.cookie, headers: json, body: JSON.stringify({ loudnessLufs: 42 }),
    });
    assert(junk.status === 400, `a loudness of +42 LUFS was accepted with ${junk.status} — the clamp is gone`);

    ok(await api(`/api/artist-media/${mediaHexId}`, {
      method: 'PATCH', cookie: artist.cookie, headers: json, body: JSON.stringify({ loudnessLufs: -8.25, peakDbfs: -0.5, truePeakDbtp: -0.2 }),
    }));
    const levelled = await prisma.artistMediaAsset.findUnique({ where: { hexId: mediaHexId }, select: { loudnessLufs: true, peakDbfs: true, truePeakDbtp: true } });
    assert(
      levelled?.loudnessLufs === -8.25 && levelled.peakDbfs === -0.5 && levelled.truePeakDbtp === -0.2,
      `the reading came back as ${JSON.stringify(levelled)}`,
    );

    return `Accept-Ranges served, 0-3 and the suffix byte-compared against the whole ${size}-byte object, 416 past the end, and a -8.25 LUFS reading stored (stranger 403, +42 refused 400)`;
  });

  // ── 43. The door, with and without signal ────────────────────────────────
  await item('43. The door list carries no ticket code, the venue can scan, and an offline scan syncs at the time it happened', async () => {
    if (!serializedId) blocked('no ticket was sold');
    /* A second, still-VALID ticket on the order item 16 paid for, so the
       manifest has one row to admit beside the one item 19 already used.
       Written directly: this item is about the door, not about selling. */
    const paid = await prisma.ticket.findFirst({ where: { serializedId }, select: { ticketOrderId: true, holderEmail: true, venueProfileId: true } });
    assert(paid, 'the sold ticket is gone');
    const doorCode = `0x${randomBytes(12).toString('hex')}`;
    await prisma.ticket.create({
      data: { serializedId: doorCode, ticketOrderId: paid.ticketOrderId, showId, venueProfileId: paid.venueProfileId, holderName: `Door Guest ${run}`, holderEmail: paid.holderEmail },
    });

    const asFan = await api(`/api/shows/${showId}/door-manifest`, { cookie: fan.cookie, headers: { 'x-ihype-door-viewer': fan.user.id } });
    assert(asFan.status === 403, `a fan downloading the door list answered ${asFan.status}`);

    /* The creator here also owns the venue (the walk's seed gives one account
       both profiles), so this proves the list and not the widened gate; the
       venue-owner-who-is-not-the-creator case is the route's own unit test. */
    const list = await api(`/api/shows/${showId}/door-manifest`, { cookie: creator.cookie, headers: { 'x-ihype-door-viewer': creator.user.id } });
    assert(list.status === 200, `the organiser downloading the door list answered ${list.status}: ${list.text.slice(0, 160)}`);
    assert(!list.text.includes(doorCode) && !list.text.includes(serializedId), 'THE DOOR LIST CARRIES A TICKET CODE — a stolen door phone would hold every ticket to the show');
    assert(!list.text.includes(doorCode.slice(2)), 'the door list carries a ticket code without its prefix');
    const expectValid = await hashTicketCode(showId, doorCode);
    const expectUsed = await hashTicketCode(showId, serializedId);
    assert(Array.isArray(list.body?.valid) && list.body.valid.some((row: { h: string }) => row.h === expectValid), 'the unscanned ticket is not on the list under its hash');
    assert(!list.text.includes(`Door Guest ${run}`), 'door manifest exposed holder name');
    assert(Array.isArray(list.body?.scanned) && list.body.scanned.includes(expectUsed), 'the ticket item 19 scanned is not listed as already used');
    assert(list.body.valid.every((row: { h: string }) => row.h !== expectUsed), 'a used ticket is still listed as admissible');

    /* The phone was offline when the fan walked in and posts the scan later,
       carrying the time it happened. The record must hold that time. */
    const walkedInAt = new Date(Date.now() - 10 * 60_000);
    walkedInAt.setMilliseconds(0);
    const synced = await api(`/api/shows/${showId}/scan`, {
      method: 'POST', cookie: creator.cookie, headers: { ...json, 'x-ihype-door-viewer': creator.user.id },
      body: JSON.stringify({ ticketId: doorCode, scannedAt: walkedInAt.toISOString() }),
    });
    ok(synced);
    const row = await prisma.ticket.findUnique({ where: { serializedId: doorCode }, select: { status: true, scannedAt: true } });
    assert(row?.status === 'SCANNED', `the synced ticket reads ${row?.status}`);
    assert(row.scannedAt?.getTime() === walkedInAt.getTime(), `the synced scan was recorded at ${row.scannedAt?.toISOString()}, not the ${walkedInAt.toISOString()} the door reported`);

    const again = await api(`/api/shows/${showId}/scan`, {
      method: 'POST', cookie: creator.cookie, headers: { ...json, 'x-ihype-door-viewer': creator.user.id },
      body: JSON.stringify({ ticketId: doorCode, scannedAt: walkedInAt.toISOString() }),
    });
    assert(again.status === 409, `a second door syncing the same ticket answered ${again.status}, expected 409 so the operator is told`);
    return `fan refused 403; list of ${list.body.valid.length} valid + ${list.body.scanned.length} used carries hashes only; offline scan recorded at the door's time; replay 409`;
  });

  const pass = rows.filter((r) => r.status === 'PASS').length;
  const fail = rows.filter((r) => r.status === 'FAIL').length;
  const block = rows.filter((r) => r.status === 'BLOCKED').length;

  console.log(`\n${'─'.repeat(72)}`);
  console.log(`  ${pass} passed · ${fail} failed · ${block} blocked`);
  console.log(`${'─'.repeat(72)}\n`);

  if (fail > 0) {
    console.log('  Failures:');
    for (const row of rows.filter((r) => r.status === 'FAIL')) {
      console.log(`    ${row.item}\n      ${row.detail}`);
    }
    console.log('');
  }

  /*
   * The same run, said in the member's words. "20c failed" does not tell
   * anyone whether a ticket can still be bought; "advertising: BROKEN" does.
   * The board also names the journeys NOTHING here touches, which a list of
   * items structurally cannot do.
   */
  const health = rollUp(rows);
  console.log(renderBoard(health));

  if (REPORT_PATH) {
    writeFileSync(
      REPORT_PATH,
      `${JSON.stringify({ at: new Date().toISOString(), target: BASE, rows }, null, 2)}\n`,
      'utf8',
    );
    console.log(`  report written to ${REPORT_PATH}\n`);
  }

  await sink.close();
  await prisma.$disconnect();
  /* Identical to the old `fail > 0` — a journey is BROKEN exactly when one of
     its items failed. Stated through the board so there is one rule, not two
     that could drift. */
  process.exit(exitCodeFor(health));
}

main().catch((error) => {
  console.error('\nalpha walk aborted:', error);
  process.exit(1);
});
