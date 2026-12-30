/**
 * Runs the authenticated Playwright e2e suite (auth.spec.ts, passkey.spec.ts,
 * etc.) against the REAL Workers runtime (workerd) instead of `next dev`.
 *
 * Why this exists: src/lib/db.ts intentionally imports the wasm/workerd-only
 * Prisma query engine (see the comment at the top of that file — plain
 * '@prisma/client' silently picks the wrong engine in a real Workers build,
 * which caused a documented production outage). That engine cannot load
 * under plain `next dev`. auth()'s jwt callback does a DB read on every
 * request (not just sign-in), so under `next dev` every authenticated
 * request 401s — no authenticated e2e test can ever pass there, regardless
 * of secrets. playwright.config.ts's default webServer (`npm run dev`) is
 * fine for the always-on public-smoke suite (no auth, no DB reads on the
 * paths it hits) but cannot support this suite.
 *
 * Boot/teardown here deliberately mirrors scripts/workerd-smoke.mjs's
 * proven approach (stripped wrangler config, WRANGLER_HYPERDRIVE_LOCAL_
 * CONNECTION_STRING_HYPERDRIVE for local Postgres, boot-then-poll,
 * SIGTERM-then-SIGKILL process-tree teardown) rather than reinventing it,
 * since that script already solves the same "boot a real workerd instance
 * in CI" problem for a different purpose.
 *
 * Prerequisites (CI provides these; see .github/workflows/ci.yml):
 *   - `npm run cf:build` has already produced `.open-next/`, built with
 *     NEXT_PUBLIC_BASE_URL/NEXT_PUBLIC_APP_URL matching E2E_WORKERD_PORT
 *     below — NEXT_PUBLIC_* values are inlined into the bundle at build
 *     time, so a mismatch here breaks anything origin-sensitive (WebAuthn
 *     registration/auth checks the request origin against this value).
 *   - E2E_WORKERD_DATABASE_URL points at a Postgres with the schema applied
 *     (prisma db push) and pg_trgm/citext extensions created.
 *
 * Usage: node scripts/e2e-workerd.mjs [optional Playwright test files]
 * Example: node scripts/e2e-workerd.mjs e2e/auth.spec.ts
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSkips, envShapedSkips } from './lib/playwright-skips.mjs';

const PORT = Number(process.env.E2E_WORKERD_PORT || 8787);
// Must be 'localhost', not '127.0.0.1': WebAuthn RP IDs (derived from this
// URL's hostname in src/lib/passkey.ts's getRpInfo()) cannot be raw IP
// addresses — browsers reject registration with "invalid domain". 'localhost'
// is the one hostname browsers specifically carve out an exception for.
const BASE = `http://localhost:${PORT}`;
const DB_URL = process.env.E2E_WORKERD_DATABASE_URL;
const AUTH_SECRET = process.env.AUTH_SECRET || 'e2e-workerd-auth-secret-0123456789';
const NEXTAUTH_SECRET = process.env.NEXTAUTH_SECRET || AUTH_SECRET;
const BOOT_TIMEOUT_MS = 120_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;
/* `wrangler dev` kills itself when its own ProxyWorker throws, and a client
   that disconnects mid-response makes it throw: "Error in ProxyController:
   Error inside ProxyWorker" with cause "Network connection lost." A browser
   aborts requests as a matter of course — a hard navigation over a streaming
   RSC fetch, Playwright closing a page mid-load — so this is not a fault we
   can design out of the tests. One shard boots one server, so that death used
   to fail every test after it with ECONNREFUSED: 10 in PR #752, 9 in #756,
   25 locally, each time reading as a wall of unrelated breakage rather than
   one crash. Restarting keeps the cost at the tests actually in flight, which
   Playwright's own retries then recover. Capped so a server that cannot boot
   at all still fails the run instead of looping. */
const MAX_DEV_SERVER_RESTARTS = 5;
const TMP_CONFIG = '.wrangler-e2e-workerd.toml';
/* Where the running worker's local KV/R2/D1 state lives, published for the
   acceptance walk (a separate process in --serve mode). The admin console's
   destructive actions want a recent passkey re-auth recorded in KV, and the
   only honest way for the walk to satisfy that from outside the worker is to
   write the same key the reauth route writes — into the same store, with
   `wrangler kv key put --local --persist-to <this path>`. */
const PERSIST_SIDECAR = '.wrangler-e2e-workerd.persist';
const WRANGLER_CLI = join(process.cwd(), 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const PLAYWRIGHT_CLI = join(process.cwd(), 'node_modules', 'playwright', 'cli.js');
const SERVE_ONLY = process.argv.includes('--serve');
const REQUESTED_TESTS = process.argv.slice(2).filter((argument) => argument !== '--serve');
// Each default shard gets a fresh workerd process:
// the production bundle is intentionally large and a single long-lived local
// isolate can retain compiled route modules until it reaches workerd's V8 heap
// ceiling. Fresh isolates mirror separate production requests more closely
// and keep a real runtime failure from being hidden behind a larger heap.
// NOTE: this list is an ALLOWLIST, not a glob — a new spec file added to e2e/
// does not run in CI until its name appears here. A contract suite that never
// executes protects nothing while looking green, so add the file in the same
// commit that adds the spec.
//
// `responsive.spec.ts` is the runbook's automated gate 6. It is here so it
// runs under the `full-ci` label rather than only when someone remembers the
// launch checklist — the runbook cited it for weeks while neither the script
// nor the spec existed. `npm run test:e2e:responsive` runs it alone.
const DEFAULT_TEST_SHARDS = [
  ['e2e/support-dialog.spec.ts'],
  ['e2e/accessibility.spec.ts'],
  // The SIGNED-IN half of the same question. `accessibility.spec.ts` covers
  // four signed-out pages; until 2026-09-15 no automated accessibility check
  // had ever loaded a route under `/app/*`, which is the product. Own shard
  // for the reason every shard below has one.
  ['e2e/accessibility-shell.spec.ts'],
  // The alpha acceptance list's creation flows (page creator, advertiser
  // signup, track upload, event publish). Its own shard on purpose: a fresh
  // workerd per shard keeps it clear of the per-request PrismaClient memory
  // growth that long shards accumulate.
  ['e2e/creation-flows.spec.ts'],
  // The new artist and venue website builder must be reachable, owner-only,
  // mobile-safe and publish only with the explicit privacy gates.
  ['e2e/profile-sites.spec.ts'],
  ['e2e/site-draw-geometry.spec.ts'],
  ['e2e/automatic-site-builder.spec.ts'],
  ['e2e/creator-readiness.spec.ts'],
  ['e2e/creator-workspace.spec.ts'],
  // Alpha list step 5: playlist rename/two-tap delete and the ownership
  // boundary. Destructive paths, so they get their own shard and their own
  // fresh database rows per test address.
  ['e2e/destructive-flows.spec.ts'],
  // The alpha list's engagement acts: like, hype, the liked-artists list,
  // display name, and the HYPE link hand-off. Own shard for the same reason as
  // the two above — these write member state, and a fresh workerd keeps the
  // shard clear of the per-request PrismaClient growth.
  ['e2e/engagement-flows.spec.ts', 'e2e/empty-launch-surfaces.spec.ts'],
  ['e2e/local-scene.spec.ts', 'e2e/artist-radio.spec.ts'],
  ['e2e/auth.spec.ts', 'e2e/passkey.spec.ts'],
  ['e2e/mmm-shell.spec.ts'],
  ['e2e/quarterly-suggestions.spec.ts'],
  ['e2e/data-saving-playback.spec.ts'],
  ['e2e/ad-playback-integrity.spec.ts', 'e2e/media-privacy.spec.ts'],
  ['e2e/listening-discovery-library.spec.ts'],
  ['e2e/signed-in-header.spec.ts'],
  ['e2e/mobile-member-audit.spec.ts'],
  ['e2e/ticket-transfer.spec.ts', 'e2e/offline-ticket.spec.ts'],
  ['e2e/mmm-panes.spec.ts', 'e2e/profile-referral-nav.spec.ts'],
  // The quick-start guide (row 526): the one dialog a new member sees first.
  ['e2e/getting-started.spec.ts'],
  ['e2e/responsive.spec.ts'],
  ['e2e/public-smoke.spec.ts', 'e2e/info-links.spec.ts'],
  // ADDED 2026-09-15. These six existed and ran NOWHERE — not here, not in
  // the nightly, which only uses `--serve` to host the acceptance walk. Each
  // was written as the durable proof of a specific fix: the offline door (row
  // 376), the Spanish document (row 426), the venue wall clock (row 464), the
  // theme and language pills (row 352), the header search, and the admin
  // console (row 432). `admin-console` had ROTTED from never running: it read
  // `process.env.DATABASE_URL`, which CI points at a placeholder on purpose,
  // so it could not have passed here.
  //
  // THE ALLOWLIST COMMENT ABOVE SAYS TO ADD THE FILE IN THE SAME COMMIT AS THE
  // SPEC, and six commits did not. A spec that never executes protects nothing
  // while looking green — the same defect `audit:mounts` catches for
  // components and `api-method-callers` for routes, in the one tree neither of
  // them scans. `wiring-guards.test.ts` now refuses a spec no shard names.
  ['e2e/door-offline.spec.ts'],
  ['e2e/locale-hydration.spec.ts', 'e2e/show-door-time.spec.ts'],
  ['e2e/accessibility-settings.spec.ts', 'e2e/public-search.spec.ts'],
  ['e2e/admin-console.spec.ts'],
];
const TEST_SHARDS = SERVE_ONLY
  ? [[]]
  : REQUESTED_TESTS.length > 0
  ? [REQUESTED_TESTS]
  : DEFAULT_TEST_SHARDS;

if (!DB_URL) {
  console.error('[e2e-workerd] E2E_WORKERD_DATABASE_URL is required');
  process.exit(1);
}

const PERSIST_ROOT = mkdtempSync(join(tmpdir(), 'ihype-e2e-workerd-'));

function tomlString(value) {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function upsertTomlVariable(varsSection, name, value) {
  const assignment = `${name} = "${tomlString(value)}"`;
  const pattern = new RegExp(`^${name}\\s*=.*$`, 'm');
  if (pattern.test(varsSection)) return varsSection.replace(pattern, assignment);
  return varsSection.replace(/\[vars\]\r?\n/, (m) => `${m}${assignment}\n`);
}

// Derived from the real wrangler.toml at runtime, same rationale as
// workerd-smoke.mjs's writeStrippedConfig(): bindings can't drift between
// two hand-maintained files, minus [build] (would redundantly rerun cf:build
// on `wrangler dev` startup) and [ai] (remote-only, refuses to start
// without CLOUDFLARE_API_TOKEN; app call sites already degrade without it).
function writeStrippedConfig() {
  const source = readFileSync('wrangler.toml', 'utf8');
  let stripped = source;
  for (const section of ['build', 'ai']) {
    stripped = stripped.replace(new RegExp(`\\r?\\n\\[${section}\\][\\s\\S]*?(?=\\r?\\n\\[|$)`), '\n');
  }

  const varsPattern = /\r?\n\[vars\]\r?\n[\s\S]*?(?=\r?\n\[|$)/;
  let varsSection = stripped.match(varsPattern)?.[0];
  if (!varsSection) {
    throw new Error('wrangler.toml must contain a [vars] section for e2e-workerd configuration');
  }

  for (const [name, value] of Object.entries({
    DATABASE_URL: DB_URL,
    AUTH_SECRET,
    NEXTAUTH_SECRET,
    AUTH_URL: BASE,
    NEXT_PUBLIC_APP_URL: BASE,
    NEXT_PUBLIC_BASE_URL: BASE,
    /* Cloudflare's documented always-passes TEST secret, not a real one.
       `verifyTurnstileToken` fails CLOSED when no secret is set and NODE_ENV
       is production — which the built worker always reports — so without this
       every registration answers "Bot check failed" and nothing that signs a
       member up can be covered here at all. */
    TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
  })) {
    varsSection = upsertTomlVariable(varsSection, name, value);
  }

  /* THE MONEY PATH IS ONLY TESTABLE IF THE WORKER GETS THE MONEY VARIABLES.
     Everything above is unconditional; these are forwarded only when the
     caller already has them in its own environment, so an ordinary spec run
     is unchanged and still boots with no Stripe at all.
     Why this exists: the alpha walk passes STRIPE_SECRET_KEY to ITSELF, and
     for a long time nothing passed it to the WORKER. `getPaymentProcessingReadiness()`
     reads it through `readRuntimeEnv`, i.e. out of the worker's own bindings,
     so every ticket and card call answered 503 "Paid ticketing is temporarily
     unavailable" and the ad checkout threw "STRIPE_SECRET_KEY is not
     configured". The walk recorded those as FAILURES of the product. They were
     failures of the harness: the money items had never actually run. */
  const forwarded = [
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'STRIPE_CONNECT_WEBHOOK_SECRET',
    'CRON_SECRET',
    'FEATURE_ENABLE_TICKET_PAYMENTS',
    'STRIPE_ALLOW_TEST_MODE_REHEARSAL',
    /* Without this the whole /admin console is unreachable from any browser
       run: the layout's device gate reads it through `readRuntimeEnv`, finds
       nothing, and redirects every admin URL to /admin/device-register. So no
       spec, probe or measurement has ever rendered a single admin page. Same
       shape as the session-cookie flag the nightly was missing — the harness
       was the reason, not the product. Forwarded only when the caller has it,
       like everything else here. */
    'ADMIN_DEVICE_SECRET',
    /* The walk's mail sink (src/lib/mailer.ts `emailSinkUrl`): the worker
       posts every email to this loopback URL instead of Resend, and the walk
       listens there. EMAIL_FROM rides with it because the mailer refuses to
       send from nobody, sink or not. Both honoured only when the caller set
       them, so an ordinary spec run still sends nothing anywhere. */
    'EMAIL_SINK_URL',
    'EMAIL_FROM',
  ];
  for (const name of forwarded) {
    const value = process.env[name];
    if (!value) continue;
    /* A live key must never reach a scratch worker pointed at a scratch
       database. Refuse rather than warn: the whole point of this harness is
       that it charges cards, and the only safe card to charge is a test one. */
    if (name === 'STRIPE_SECRET_KEY' && /^(sk|rk)_live_/.test(value)) {
      throw new Error('e2e-workerd refuses a live Stripe key. Use sk_test_ for the harness.');
    }
    varsSection = upsertTomlVariable(varsSection, name, value);
  }
  stripped = stripped.replace(varsPattern, varsSection);

  writeFileSync(TMP_CONFIG, stripped);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForBoot(child) {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev exited early with code ${child.exitCode}`);
    }
    try {
      await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2000) });
      return;
    } catch {
      await delay(2000);
    }
  }
  throw new Error(`wrangler dev did not become reachable within ${BOOT_TIMEOUT_MS}ms`);
}

function signalProcessTree(child, signal) {
  if (!child.pid || child.exitCode !== null) return;
  try {
    if (process.platform !== 'win32') {
      process.kill(-child.pid, signal);
      return;
    }

    // Node's child.kill() only signals the immediate Wrangler process on
    // Windows; the workerd grandchild can keep the port and heap alive. CI is
    // Linux, but local Windows verification must be truthful too, so terminate
    // the exact spawned process tree. /F is required because Windows has no
    // portable SIGTERM equivalent for console process trees.
    const result = spawnSync(
      'taskkill.exe',
      ['/pid', String(child.pid), '/t', '/f'],
      { stdio: 'ignore', windowsHide: true },
    );
    if (result.error) throw result.error;
  } catch (error) {
    if (error?.code !== 'ESRCH' && error?.code !== 'ENOENT') throw error;
  }
}

async function stopProcessTree(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  signalProcessTree(child, 'SIGTERM');
  await Promise.race([exited, delay(SHUTDOWN_TIMEOUT_MS)]);
  if (child.exitCode === null) {
    signalProcessTree(child, 'SIGKILL');
    await Promise.race([exited, delay(SHUTDOWN_TIMEOUT_MS)]);
  }
  child.unref();
}

function runPlaywright(tests) {
  /* The JSON report is how the harness learns what the run SKIPPED. Playwright
     exits 0 over a skipped test, and nearly every authenticated spec skips
     itself when `canSeedSession()` is false — a predicate on the two variables
     this harness supplies. A skip carrying that reason here is therefore a
     harness fault reading as green; see scripts/lib/playwright-skips.mjs. */
  const reportFile = join(tmpdir(), `e2e-workerd-report-${process.pid}-${Date.now()}.json`);
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [PLAYWRIGHT_CLI, 'test', '--project=chromium', '--workers=1', '--reporter=list,json', ...tests],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          // Keep Playwright non-interactive and aligned with the Workerd
          // process. In particular, the HTML reporter must not hold this
          // orchestrator open after a failing shard.
          CI: 'true',
          PLAYWRIGHT_BASE_URL: BASE,
          PLAYWRIGHT_EXTERNAL_SERVER: 'true',
          // The built worker always runs with production semantics
          // (useSecureAuthCookies() in src/lib/auth-cookie.ts checks
          // NODE_ENV === 'production'), so the session cookie NextAuth
          // reads/writes is __Secure-authjs.session-token here, unlike the
          // plain authjs.session-token that `next dev` uses.
          PLAYWRIGHT_AUTH_COOKIE_SECURE: 'true',
          PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile,
        },
      },
    );
    child.on('exit', (code) => resolve(judgeSkips(code ?? 1, reportFile)));
  });
}

/**
 * A shard that skipped an authenticated spec for want of the environment this
 * harness provides has not tested what it says it tested, whatever Playwright's
 * exit code says. Refuse it. Other skips are named so the log shows what the
 * run did NOT prove, and an unreadable report is reported rather than trusted.
 */
function judgeSkips(code, reportFile) {
  let report;
  try {
    report = JSON.parse(readFileSync(reportFile, 'utf8'));
  } catch (error) {
    console.error(`[e2e-workerd] could not read the Playwright JSON report (${error.message}); skips were not judged`);
    return code;
  } finally {
    try { rmSync(reportFile, { force: true }); } catch { /* best effort */ }
  }
  const skips = collectSkips(report);
  const envShaped = envShapedSkips(report);
  const stats = report.stats ?? {};
  console.error(`[e2e-workerd] report judged: ${stats.expected ?? '?'} passed, ${stats.unexpected ?? '?'} failed, ${skips.length} skipped`);
  if (envShaped.length > 0) {
    console.error(`[e2e-workerd] ${envShaped.length} test(s) skipped for want of the environment this harness supplies — that is a harness fault, not a pass:`);
    for (const skip of envShaped) console.error(`  ${skip.file} › ${skip.title}: ${skip.reason}`);
    return code === 0 ? 1 : code;
  }
  if (skips.length > 0) {
    console.error(`[e2e-workerd] note: ${skips.length} test(s) skipped for data reasons — the run did not prove them:`);
    for (const skip of skips) console.error(`  ${skip.file} › ${skip.title}: ${skip.reason || '(no reason given)'}`);
  }
  return code;
}

function spawnDevServer(index) {
  return spawn(
    // Launch the pinned local CLIs through the current Node executable. This
    // avoids platform-specific npx/.cmd process handling and guarantees the
    // runtime suite exercises the dependency versions in package-lock.json.
    process.execPath,
    [
      /* The dev server's own node process is what dies when a shard's heap
         outgrows the runner default — "V8 fatal error … JavaScript heap out
         of memory" at 1393 MB on a CI runner (see the note at the top of
         e2e/mmm-shell.spec.ts, and PR #747 where the crash cascaded into ten
         ECONNREFUSED "failures"). The flag rides argv so it reaches exactly
         this process: NODE_OPTIONS would leak into every node descendant
         wrangler spawns, and destabilised the suite when tried. 3 GB clears
         the measured need with room for the runner's other processes. */
      '--max-old-space-size=3072',
      WRANGLER_CLI,
      'dev',
      '--config', TMP_CONFIG,
      '--port', String(PORT),
      '--persist-to', join(PERSIST_ROOT, `shard-${index + 1}`),
      '--show-interactive-dev-session=false',
      /* Tells src/lib/db.ts it is running under this harness, which gates the
         pool's `maxUses: 1` (see makePrisma). A wrangler --var, not an OS env
         var, because process.env inside workerd reflects wrangler vars — the
         spawn env below never reaches worker code. */
      '--var', 'E2E_HARNESS:1',
    ],
    {
      stdio: ['ignore', 'inherit', 'inherit'],
      detached: process.platform !== 'win32',
      env: {
        ...process.env,
        /* MEASURED, 2026-08-27: wrangler's own node process grows with the log
           volume it forwards — ~1300 MB peak over one mmm-shell shard at the
           default level, 580 MB with this set. That process shares the machine
           with workerd (whose V8 isolate dies at its ~1.4 GB ceiling — the
           1393 MB "Mark-Compact … Aborted" crashes CI kept attributing to app
           code), so every MB the tooling does not hoard is headroom for the
           suite. Error-level still surfaces real failures; the per-request
           [wrangler:info] lines are what this silences.

           EXCEPT IN --serve (the nightly's acceptance walk). Measured
           2026-09-28: at 'error' wrangler forwards NONE of the worker's own
           console output, so nightly run 31's server log held one line while
           the walk read a 500 from the purchase route whose log.error said
           why — undiagnosable. The walk is ~50 requests, not a shard, so the
           volume argument above does not reach it. */
        WRANGLER_LOG: SERVE_ONLY ? 'log' : 'error',
        // The developer's .env normally points at next dev on :3000. This
        // isolated Worker owns :8787, so all server-side auth/WebAuthn origin
        // checks must use the same origin Playwright is exercising.
        AUTH_URL: BASE,
        NEXT_PUBLIC_APP_URL: BASE,
        NEXT_PUBLIC_BASE_URL: BASE,
        // See workerd-smoke.mjs for why this specific (deprecated-but-working)
        // variable name is used instead of the documented CLOUDFLARE_ prefix.
        WRANGLER_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: DB_URL,
        CI: 'true',
      },
    },
  );
}

async function runShard(tests, index) {
  let child = spawnDevServer(index);
  let stopping = false;
  let restarts = 0;

  /* Watch one specific process instance. The `child` binding is reassigned on
     restart, so the guard has to compare against the instance this handler was
     registered for — reading the binding would let a stale exit event restart
     a server that is already running. */
  const watch = (instance) => {
    instance.once('exit', (code) => {
      if (stopping || instance !== child) return;
      if (restarts >= MAX_DEV_SERVER_RESTARTS) {
        console.error(`[e2e-workerd] dev server died (code ${code}) and hit the ${MAX_DEV_SERVER_RESTARTS}-restart cap; leaving it down`);
        return;
      }
      restarts += 1;
      console.error(`[e2e-workerd] dev server died (code ${code}) mid-run — restart ${restarts}/${MAX_DEV_SERVER_RESTARTS}`);
      // Let the operating system release :8787 before rebinding it, the same
      // reason run() waits between shards.
      delay(1000)
        .then(() => {
          if (stopping) return undefined;
          child = spawnDevServer(index);
          watch(child);
          return waitForBoot(child);
        })
        .then(() => {
          if (!stopping) console.error('[e2e-workerd] dev server back up');
        })
        .catch((error) => {
          console.error('[e2e-workerd] dev server restart failed:', error.message);
        });
    });
  };

  let exitCode = 1;
  try {
    await waitForBoot(child);
    if (SERVE_ONLY) {
      /* Supervised too, and for the same reason: a person holding this server
         open to measure or hand-check a surface loses the rest of their session
         to one aborted request otherwise. That is not hypothetical — it voided
         22 of 36 route/width pairs while `measure:layout` was being built. The
         session now ends on a signal rather than on the child's exit, which is
         what Ctrl-C already sent. */
      watch(child);
      console.log(`[e2e-workerd] Local authenticated preview ready on ${BASE} (supervised; Ctrl-C to stop)`);
      await new Promise((resolve) => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
      });
      exitCode = 0;
    } else {
      watch(child);
      console.log(`[e2e-workerd] Ready on ${BASE}; shard ${index + 1}/${TEST_SHARDS.length}: ${tests.join(', ')}`);
      exitCode = await runPlaywright(tests);
      if (restarts > 0) {
        console.error(`[e2e-workerd] note: the dev server was restarted ${restarts}x during this shard`);
      }
    }
  } catch (error) {
    console.error('[e2e-workerd]', error);
    exitCode = 1;
  } finally {
    stopping = true;
    await stopProcessTree(child);
  }

  return exitCode;
}

async function run() {
  writeStrippedConfig();
  writeFileSync(PERSIST_SIDECAR, `${join(PERSIST_ROOT, 'shard-1')}\n`);

  let exitCode = 0;
  try {
    for (const [index, tests] of TEST_SHARDS.entries()) {
      exitCode = await runShard(tests, index);
      if (exitCode !== 0) break;
      // Give the operating system a moment to release the listening socket
      // before the next fresh workerd process binds the same port.
      await delay(500);
    }
  } finally {
    rmSync(TMP_CONFIG, { force: true });
    rmSync(PERSIST_SIDECAR, { force: true });
    try {
      rmSync(PERSIST_ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      // Windows may briefly retain a Miniflare SQLite handle after the
      // process tree exits. Do not replace the actual test result with a
      // best-effort temporary-directory cleanup error.
      console.warn(`[e2e-workerd] Could not remove temporary state: ${error.message}`);
    }
  }

  process.exit(exitCode);
}

run();
