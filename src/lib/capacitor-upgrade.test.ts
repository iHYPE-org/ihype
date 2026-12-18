import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolveInternalPath, needsBrowserNavigation } from './deep-link';
import config from '../../capacitor.config';
import { openExternalUrl } from './open-external';

const mocks = vi.hoisted(() => ({
  isNativePlatform: vi.fn(),
  addListener: vi.fn(),
  open: vi.fn(),
  remove: vi.fn(),
  assign: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: mocks.isNativePlatform } }));
vi.mock('@capacitor/browser', () => ({ Browser: { addListener: mocks.addListener, open: mocks.open } }));

describe('native isolation and link routing', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('window', { location: { assign: mocks.assign } });
    mocks.isNativePlatform.mockReturnValue(true);
    mocks.addListener.mockResolvedValue({ remove: mocks.remove });
    mocks.open.mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the production WebView HTTPS-only without navigation allowlisting', () => {
    expect(new URL(config.server!.url!).protocol).toBe('https:');
    expect(config.server!.cleartext).toBe(false);
    expect(config.server).not.toHaveProperty('allowNavigation');
    expect(config.appId).toBe('com.ihype.app');
    expect(config.appendUserAgent).toBe('iHYPEApp/1');
  });

  it('opens payment trips outside the bridge and refreshes when the tab is dismissed', async () => {
    const onReturn = vi.fn();
    const url = 'https://checkout.stripe.com/c/pay/test-only';
    await openExternalUrl(url, { onReturn });
    expect(mocks.addListener).toHaveBeenCalledWith('browserFinished', expect.any(Function));
    expect(mocks.addListener.mock.invocationCallOrder[0]).toBeLessThan(mocks.open.mock.invocationCallOrder[0]);
    expect(mocks.open).toHaveBeenCalledWith({ url, presentationStyle: 'popover' });
    expect(mocks.assign).not.toHaveBeenCalled();
    expect(onReturn).not.toHaveBeenCalled();
    mocks.addListener.mock.calls[0][1]();
    expect(mocks.remove).toHaveBeenCalledOnce();
    expect(onReturn).toHaveBeenCalledOnce();
  });

  it('preserves web navigation and degraded native fallback', async () => {
    const url = 'https://connect.stripe.com/test-only';
    mocks.isNativePlatform.mockReturnValue(false);
    await openExternalUrl(url);
    expect(mocks.assign).toHaveBeenCalledWith(url);
    expect(mocks.open).not.toHaveBeenCalled();
    mocks.isNativePlatform.mockReturnValue(true);
    mocks.open.mockRejectedValueOnce(new Error('Browser unavailable'));
    await openExternalUrl(url);
    expect(mocks.remove).toHaveBeenCalledOnce();
    expect(mocks.assign).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['https://ihype.org/shows/test?x=1#details', '/shows/test?x=1#details'],
    ['https://www.ihype.org/artists/test', '/artists/test'],
    ['/app/map', '/app/map'],
    ['https://ihype.org/api/auth/magic?token=fake', '/api/auth/magic?token=fake'],
  ])('preserves legitimate link %s', (url, path) => {
    expect(resolveInternalPath(url)).toBe(path);
  });

  it.each([
    'https://ihype.org.example.invalid/shows/test',
    'https://checkout.stripe.com/test',
    'http://ihype.org/shows/test',
    '//example.invalid/path',
    'https://ihype.org/admin',
    'https://ihype.org/cdn-cgi/access/login',
  ])('rejects external or browser-only route %s', (url) => {
    expect(resolveInternalPath(url)).toBeNull();
  });

  it('preserves full navigation for magic-link route handlers', () => {
    expect(needsBrowserNavigation('/api/auth/magic?token=fake')).toBe(true);
    expect(needsBrowserNavigation('/shows/test')).toBe(false);
  });

  it('preserves native associated domains and scene handoff declarations', () => {
    const entitlements = readFileSync('ios/App/App/App.entitlements', 'utf8');
    expect(entitlements).toContain('applinks:ihype.org');
    expect(entitlements).toContain('webcredentials:ihype.org');
    const scene = readFileSync('ios/App/App/SceneDelegate.swift', 'utf8');
    for (const method of ['willConnectTo', 'openURLContexts', 'continue']) {
      expect(scene).toMatch(new RegExp('SceneDelegateProxy\\.shared\\.scene\\(scene, ' + method));
    }
    const manifest = readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
    expect(manifest).toContain('android:autoVerify="true"');
    expect(manifest).toContain('android:scheme="https" android:host="ihype.org"');
  });
});
