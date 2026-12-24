'use client';

import { createContext, useContext, useEffect, useId, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useI18n } from '@/components/I18nProvider';

/**
 * The selectable grounds (owner, 2026-08-24: "Can you add different themes to
 * the app? Like dark, flowery, street, metal, classical?"). 'console' is the
 * default cream board and is expressed as the ABSENCE of the data-theme
 * attribute — the token blocks in globals.css only exist for the other five.
 * High contrast is not in this list on purpose: it is an accessibility mode,
 * not a theme, and it wins over any of these on specificity.
 */
export const THEMES = ['console', 'dark', 'flowery', 'street', 'metal', 'classical'] as const;
export type ThemeName = (typeof THEMES)[number];

export function clampTheme(value: unknown): ThemeName {
  return THEMES.includes(value as ThemeName) ? (value as ThemeName) : 'console';
}

type AccessibilitySettings = {
  theme: ThemeName;
  highContrast: boolean;
  largeText: boolean;
  reduceMotion: boolean;
  underlineLinks: boolean;
  readableFont: boolean;
  /**
   * Content scale, 0.85–1.4, stepped by 0.05 — the app shell's "Text size"
   * card (A − / A + / Reset, label shows %). Distinct from `largeText`, which
   * is the existing single on/off toggle and stays for the surfaces already
   * built against `html.a11y-large-text`. This one applies as a root font
   * scale (a CSS custom property), never a transform, so text reflows instead
   * of being magnified.
   */
  textScale: number;
};

const STORAGE_KEY = 'ihype-accessibility-settings';

export const TEXT_SCALE_MIN = 0.85;
export const TEXT_SCALE_MAX = 1.4;
export const TEXT_SCALE_STEP = 0.05;

/** Keeps a restored/typed value inside the designed range and on the step. */
export function clampTextScale(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return 1;
  const bounded = Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, numeric));
  return Number(bounded.toFixed(2));
}

/**
 * Re-reads the reader's SYSTEM text size and republishes it as
 * `--ihype-os-text-scale`.
 *
 * The bootstrap in `layout.tsx` does this once before first paint, which is
 * what a cold launch needs; this exists for the other case. Inside the
 * Capacitor WebView the app is very often resumed rather than launched, and a
 * reader who goes to Settings to make text bigger comes BACK to a page that
 * was never reloaded — so without a re-probe the change they just made would
 * appear not to work, which is the failure this whole mechanism exists to fix.
 *
 * Deliberately duplicates the bootstrap's logic rather than sharing it: the
 * bootstrap is a string injected into <head> and cannot import. The three
 * guards are the same and the reasoning for them is written out there.
 */
export function refreshSystemTextScale(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 1;
  const root = document.documentElement;
  try {
    if (!window.CSS?.supports('font', '-apple-system-body')) return 1;
    const probe = document.createElement('div');
    probe.style.cssText = 'font:-apple-system-body;position:absolute;top:-9999px;visibility:hidden';
    root.appendChild(probe);
    const px = Number.parseFloat(getComputedStyle(probe).fontSize);
    probe.remove();
    if (!Number.isFinite(px) || px <= 0) return 1;
    const scale = Math.max(1, px / 17);
    root.style.setProperty('--ihype-os-text-scale', String(scale));
    return scale;
  } catch {
    return 1;
  }
}

const defaultSettings: AccessibilitySettings = {
  theme: 'console',
  highContrast: false,
  largeText: false,
  reduceMotion: false,
  underlineLinks: false,
  readableFont: false,
  textScale: 1
};

function getStoredSettings() {
  if (typeof window === 'undefined') {
    return defaultSettings;
  }

  const storedValue = window.localStorage.getItem(STORAGE_KEY);
  if (!storedValue) {
    return defaultSettings;
  }

  try {
    const parsed = JSON.parse(storedValue) as Partial<AccessibilitySettings>;
    return {
      ...defaultSettings,
      ...parsed,
      // A stored value predating this field, or one edited by hand, must not
      // be able to shrink the UI to nothing or blow it past the design range.
      textScale: clampTextScale(parsed.textScale ?? defaultSettings.textScale),
      // A stored theme name that no longer exists must fall back to the
      // console board, never to a bare attribute pointing at no token block.
      theme: clampTheme(parsed.theme)
    };
  } catch {
    window.localStorage.removeItem(STORAGE_KEY);
    return defaultSettings;
  }
}

function applyClass(className: string, enabled: boolean) {
  document.documentElement.classList.toggle(className, enabled);
}

type AccessibilityContextValue = {
  settings: AccessibilitySettings;
  updateSetting: <Key extends keyof AccessibilitySettings>(key: Key, value: AccessibilitySettings[Key]) => void;
  resetSettings: () => void;
};

const AccessibilityContext = createContext<AccessibilityContextValue | null>(null);

/**
 * Mounted once at the app root (AppProviders), independent of whether the
 * Accessibility panel UI is open — a saved preference (high contrast,
 * larger text, etc.) needs to re-apply on every fresh page load, not just
 * while AccessibilityControls itself happens to be mounted (e.g. only while
 * the nav drawer containing it is open).
 */
export function AccessibilityProvider({ children }: { children: ReactNode }) {
  const [hasLoaded, setHasLoaded] = useState(false);
  const [settings, setSettings] = useState<AccessibilitySettings>(defaultSettings);

  useEffect(() => {
    setSettings(getStoredSettings());
    setHasLoaded(true);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    // Nothing is applied until the stored settings are in hand. This effect
    // used to run once with `defaultSettings` on the very first commit — the
    // load effect above sets state but the re-render has not happened yet — so
    // every page load REMOVED the `data-theme` the <head> bootstrap had just
    // stamped and put it back a frame later: a flash of the default ground for
    // every themed member, and a reload that measured `null` for a beat
    // (caught by e2e/accessibility-settings.spec.ts, 2026-09-05). The bootstrap
    // owns the first paint; this effect owns every change after it.
    if (!hasLoaded) return;

    // The default ground is the ABSENCE of the attribute — a data-theme that
    // names no block would still flip any [data-theme] selector a stylesheet
    // grows later, so 'console' removes it rather than setting it.
    if (settings.theme === 'console') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', settings.theme);
    // The OS status-bar/browser-chrome tint follows the ground, or a dark
    // theme sits under a cream strip. Read back the resolved token rather
    // than duplicating the palette here.
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      const ground = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      if (ground) themeColorMeta.setAttribute('content', ground);
    }
    applyClass('high-contrast', settings.highContrast);
    applyClass('a11y-large-text', settings.largeText);
    applyClass('a11y-reduce-motion', settings.reduceMotion);
    applyClass('a11y-underline-links', settings.underlineLinks);
    applyClass('a11y-readable-font', settings.readableFont);
    document.documentElement.style.setProperty('--ihype-text-scale', String(settings.textScale));

    if (hasLoaded) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    }
  }, [hasLoaded, settings]);

  // A resumed WebView never re-runs the <head> bootstrap, so the system text
  // size is re-read whenever the app comes back to the foreground.
  useEffect(() => {
    const reprobe = () => refreshSystemTextScale();
    reprobe();
    document.addEventListener('visibilitychange', reprobe);
    window.addEventListener('pageshow', reprobe);
    return () => {
      document.removeEventListener('visibilitychange', reprobe);
      window.removeEventListener('pageshow', reprobe);
    };
  }, []);

  function updateSetting<Key extends keyof AccessibilitySettings>(
    key: Key,
    value: AccessibilitySettings[Key]
  ) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  function resetSettings() {
    setSettings(defaultSettings);
    window.localStorage.removeItem(STORAGE_KEY);
  }

  return (
    <AccessibilityContext.Provider value={{ settings, updateSetting, resetSettings }}>
      {children}
    </AccessibilityContext.Provider>
  );
}

/**
 * Read/write the shared preference record. Returns inert defaults outside the
 * provider so a component can never crash on a missing context — the same
 * defensive shape `AccessibilityControls` already used inline.
 */
export function useAccessibilitySettings(): AccessibilityContextValue {
  const ctx = useContext(AccessibilityContext);
  return ctx ?? { settings: defaultSettings, updateSetting: () => {}, resetSettings: () => {} };
}

export function AccessibilityControls({ inline = false, compact = false }: { inline?: boolean; compact?: boolean } = {}) {
  const { t } = useI18n();
  const panelId = useId();
  const [isOpen, setIsOpen] = useState(inline);
  const ctx = useContext(AccessibilityContext);
  const settings = ctx?.settings ?? defaultSettings;
  const updateSetting = ctx?.updateSetting ?? (() => {});
  const resetSettings = ctx?.resetSettings ?? (() => {});

  useEffect(() => {
    if (!isOpen || inline) {
      return;
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    }

    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [inline, isOpen]);

  const activeCount = [
    settings.highContrast,
    settings.largeText,
    settings.reduceMotion,
    settings.underlineLinks,
    settings.readableFont
  ].filter(Boolean).length;

  const panel = (
    <section
      aria-label={t('accessibilityControls.panelAriaLabel', 'Accessibility settings')}
      className={inline ? 'a11y-panel a11y-panel-inline' : 'a11y-panel'}
      id={panelId}
    >
      <div className="a11y-panel-head">
        <div>
          <strong>{t('accessibilityControls.heading', 'Accessibility')}</strong>
          <p className="meta">{t('accessibilityControls.subheading', 'Preferences apply across the full site on this device.')}</p>
        </div>
        {!inline ? (
          <button className="a11y-close" onClick={() => setIsOpen(false)} type="button">
            {t('accessibilityControls.close', 'Close')}
          </button>
        ) : null}
      </div>

      <div className="a11y-option-grid">
        <label className="a11y-option">
          <input
            checked={settings.highContrast}
            onChange={(event) => updateSetting('highContrast', event.target.checked)}
            type="checkbox"
          />
          <span>
            <strong>{t('accessibilityControls.highContrastLabel', 'High contrast')}</strong>
            <small>{t('accessibilityControls.highContrastDesc', 'Maximizes text and border contrast.')}</small>
          </span>
        </label>

        <label className="a11y-option">
          <input
            checked={settings.largeText}
            onChange={(event) => updateSetting('largeText', event.target.checked)}
            type="checkbox"
          />
          <span>
            <strong>{t('accessibilityControls.largerTextLabel', 'Larger text')}</strong>
            <small>{t('accessibilityControls.largerTextDesc', 'Increases base text size site-wide.')}</small>
          </span>
        </label>

        <label className="a11y-option">
          <input
            checked={settings.reduceMotion}
            onChange={(event) => updateSetting('reduceMotion', event.target.checked)}
            type="checkbox"
          />
          <span>
            <strong>{t('accessibilityControls.reduceMotionLabel', 'Reduce motion')}</strong>
            <small>{t('accessibilityControls.reduceMotionDesc', 'Minimizes animation and smooth scrolling.')}</small>
          </span>
        </label>

        <label className="a11y-option">
          <input
            checked={settings.underlineLinks}
            onChange={(event) => updateSetting('underlineLinks', event.target.checked)}
            type="checkbox"
          />
          <span>
            <strong>{t('accessibilityControls.underlineLinksLabel', 'Underline links')}</strong>
            <small>{t('accessibilityControls.underlineLinksDesc', 'Makes text links easier to identify.')}</small>
          </span>
        </label>

        <label className="a11y-option">
          <input
            checked={settings.readableFont}
            onChange={(event) => updateSetting('readableFont', event.target.checked)}
            type="checkbox"
          />
          <span>
            <strong>{t('accessibilityControls.readableFontLabel', 'Readable font')}</strong>
            <small>{t('accessibilityControls.readableFontDesc', 'Uses a simpler font stack for long reading.')}</small>
          </span>
        </label>
      </div>

      <div className="a11y-actions">
        <button className="a11y-close" onClick={resetSettings} type="button">
          {t('accessibilityControls.reset', 'Reset')}
        </button>
        {!inline ? (
          <button
            onClick={() => setIsOpen(false)}
            type="button"
            style={{
              background: 'var(--accent)', color: 'var(--ink-on-accent)', border: 'none',
              borderRadius: 999, padding: '8px 16px', fontSize: '0.9375rem', fontWeight: 700, cursor: 'pointer',
            }}
          >
            {t('accessibilityControls.apply', 'Apply')}
          </button>
        ) : null}
      </div>
    </section>
  );

  if (inline) {
    return panel;
  }

  return (
    <div className="a11y-menu">
      <button
        aria-label={t('accessibilityControls.openAriaLabel', 'Open accessibility preferences')}
        aria-controls={panelId}
        aria-expanded={isOpen}
        className={`nav-a11y-button${compact ? " nav-a11y-button-compact" : ""}`}
        onClick={() => setIsOpen((current) => !current)}
        type="button"
      >
        {compact ? (
          <>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="4" r="2" />
              <path d="M4 8.5 12 10l8-1.5M12 10v4.5M8 21l4-6.5 4 6.5" />
            </svg>
            {activeCount > 0 && <span className="nav-a11y-active-dot" aria-hidden="true" />}
          </>
        ) : <>{t('accessibilityControls.menuLabel', 'Accessibility')}{activeCount ? ` (${activeCount})` : ''}</>}
      </button>

      {isOpen ? panel : null}
    </div>
  );
}

export function RouteAccessibilityAnnouncer() {
  const { t } = useI18n();
  const pathname = usePathname();
  const [announcement, setAnnouncement] = useState('');

  useEffect(() => {
    const title = document.title || 'iHYPE.org';
    setAnnouncement(`${title} ${t('accessibilityControls.pageLoadedSuffix', 'loaded')}`);
  }, [pathname, t]);

  return (
    <div aria-atomic="true" aria-live="polite" className="sr-only" role="status">
      {announcement}
    </div>
  );
}
