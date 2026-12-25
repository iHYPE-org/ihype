/**
 * The real worker must never publish a newly warmed private page before its
 * required static assets can hydrate it offline. Exercise the message event,
 * not just a source-string ordering assertion.
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const TICKET = '/app/me/tickets/test-owned-ticket';
const DOOR = '/app/me/shows/test-owned-show/scan';
const SCRIPT = '/_next/static/chunks/ticket-abc.js';
const STYLE = '/_next/static/css/ticket-def.css';
const TICKETS_CACHE = 'ihype-tickets';
const page = (body = 'fresh ticket') => new Response(
  `<script src="${SCRIPT}"></script><link href="${STYLE}" rel="stylesheet"><main>${body}</main>`,
  { headers: { 'Content-Type': 'text/html' } },
);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

type Reply = { type: string; stored: number; failed: number };
type Network = (path: string, signal?: AbortSignal) => Response | Promise<Response>;

function harness(network: Network) {
  const stores = new Map<string, Map<string, Response>>();
  const writes: { cache: string; path: string }[] = [];
  const listeners: Record<string, (event: unknown) => void> = {};
  function cacheFor(name: string) {
    if (!stores.has(name)) stores.set(name, new Map());
    const entries = stores.get(name)!;
    return {
      async match(path: string) { return entries.get(path)?.clone(); },
      async put(path: string, response: Response) {
        writes.push({ cache: name, path });
        entries.set(path, response.clone());
      },
    };
  }
  const self = { addEventListener(type: string, listener: (event: unknown) => void) { listeners[type] = listener; } };
  vm.runInNewContext(readFileSync('public/sw.js', 'utf8'), {
    self, Response, URL, AbortController, setTimeout, clearTimeout,
    fetch: (path: string, init?: { signal?: AbortSignal }) => network(path, init?.signal),
    caches: {
      open: async (name: string) => cacheFor(name),
      delete: async (name: string) => stores.delete(name),
    },
  });
  function dispatch(type: string, paths: string[] = [TICKET]) {
    const replies: Reply[] = [];
    let done!: Promise<unknown>;
    listeners.message({
      data: { type, paths },
      ports: [{ postMessage(reply: Reply) { replies.push(reply); } }],
      waitUntil(promise: Promise<unknown>) { done = promise; },
    });
    return { done, replies };
  }
  return {
    dispatch, writes, cacheFor,
    ticket(path = TICKET) { return stores.get(TICKETS_CACHE)?.get(path)?.clone(); },
  };
}

describe('private offline page warming', () => {
  it.each([['WARM_TICKETS', TICKET], ['WARM_DOOR', DOOR]])(
    'publishes %s HTML and success only after its last required asset is cached',
    async (type, path) => {
      const requested = deferred<void>();
      const pendingAsset = deferred<Response>();
      const h = harness((url) => {
        if (url === path) return page();
        if (url === SCRIPT) return new Response('script');
        if (url === STYLE) {
          requested.resolve();
          return pendingAsset.promise;
        }
        throw new Error(`Unexpected request: ${url}`);
      });

      const warm = h.dispatch(type, [path]);
      await requested.promise;
      expect(h.ticket(path)).toBeUndefined();
      expect(warm.replies).toEqual([]);
      expect(h.writes.map((w) => w.path)).toEqual([SCRIPT]);

      pendingAsset.resolve(new Response('style'));
      await warm.done;
      expect(h.writes.map((w) => w.path)).toEqual([SCRIPT, STYLE, path]);
      expect(await h.ticket(path)?.text()).toContain('fresh ticket');
      expect(warm.replies).toEqual([{ type: 'WARM_RESULT', stored: 1, failed: 0 }]);
    },
  );

  it('reports a missing dependency as failure and never publishes a new ticket', async () => {
    const h = harness((url) => {
      if (url === TICKET) return page();
      return url === STYLE ? new Response('missing', { status: 404 }) : new Response('script');
    });
    const warm = h.dispatch('WARM_TICKETS');
    await warm.done;
    expect(h.ticket()).toBeUndefined();
    expect(warm.replies).toEqual([{ type: 'WARM_RESULT', stored: 0, failed: 1 }]);
  });

  it('does not overwrite a previously complete ticket when a new warm fails', async () => {
    const oldScript = '/_next/static/chunks/older-abc.js';
    let refreshed = false;
    const h = harness((url) => {
      if (url === TICKET) return refreshed
        ? page('new ticket')
        : new Response(`<script src="${oldScript}"></script><main>previous ticket</main>`);
      if (url === SCRIPT) throw new Error('network gone');
      return new Response('asset');
    });
    const original = h.dispatch('WARM_TICKETS');
    await original.done;
    expect(original.replies).toEqual([{ type: 'WARM_RESULT', stored: 1, failed: 0 }]);
    expect(h.writes.map((w) => w.path)).toEqual([oldScript, TICKET]);
    refreshed = true;

    const warm = h.dispatch('WARM_TICKETS');
    await warm.done;
    expect(await h.ticket()?.text()).toContain('previous ticket');
    expect(h.writes.filter((w) => w.path === TICKET)).toHaveLength(1);
    expect(warm.replies).toEqual([{ type: 'WARM_RESULT', stored: 0, failed: 1 }]);
  });

  it('never caches the HTML returned for a missing or expired ticket', async () => {
    const h = harness(() => new Response('Not found', { status: 404 }));
    const warm = h.dispatch('WARM_TICKETS');
    await warm.done;
    expect(h.ticket()).toBeUndefined();
    expect(warm.replies).toEqual([{ type: 'WARM_RESULT', stored: 0, failed: 1 }]);
    expect(h.writes).toEqual([]);
  });

  it('does not save a sign-in page reached through a redirect', async () => {
    const redirected = new Response('Sign in');
    Object.defineProperty(redirected, 'redirected', { value: true });
    const h = harness(() => redirected);
    const warm = h.dispatch('WARM_TICKETS');
    await warm.done;
    expect(h.ticket()).toBeUndefined();
    expect(warm.replies).toEqual([{ type: 'WARM_RESULT', stored: 0, failed: 1 }]);
  });

  it('does not let an in-flight warm recreate private data after sign-out', async () => {
    const requested = deferred<void>();
    const pendingAsset = deferred<Response>();
    const h = harness((url) => {
      if (url === TICKET) return page();
      if (url === SCRIPT) {
        requested.resolve();
        return pendingAsset.promise;
      }
      return new Response('style');
    });
    const warm = h.dispatch('WARM_TICKETS');
    await requested.promise;
    const clear = h.dispatch('CLEAR_PRIVATE', []);
    await clear.done;
    pendingAsset.resolve(new Response('script'));
    await warm.done;
    expect(h.ticket()).toBeUndefined();
    expect(h.writes.some((w) => w.cache === TICKETS_CACHE)).toBe(false);
    expect(warm.replies).toEqual([{ type: 'WARM_RESULT', stored: 0, failed: 1 }]);
  });

  it('reports a hung network asset as failed before the page timeout', async () => {
    vi.useFakeTimers();
    try {
      const requested = deferred<void>();
      const h = harness((url, signal) => {
        if (url === TICKET) return page();
        requested.resolve();
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      });
      const warm = h.dispatch('WARM_TICKETS');
      await requested.promise;
      await vi.advanceTimersByTimeAsync(18_000);
      await warm.done;
      expect(h.ticket()).toBeUndefined();
      expect(warm.replies).toEqual([{ type: 'WARM_RESULT', stored: 0, failed: 1 }]);
    } finally {
      vi.useRealTimers();
    }
  });
});
