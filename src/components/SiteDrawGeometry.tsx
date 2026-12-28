'use client';
import { useRef, useState, type PointerEvent } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { DEFAULT_SITE_GEOMETRY, geometryStyle, normalizeSiteGeometry, SITE_GEOMETRY_HEIGHT, type SiteGeometry } from '@/lib/site-geometry';

type Gesture = { pointerId: number; mode: 'draw' | 'move' | 'resize'; x: number; y: number; initial: SiteGeometry };
export function SiteDrawGeometry({ value, label, disabled, onChange, onPreview }: { value?: SiteGeometry; label: string; disabled: boolean; onChange: (next?: SiteGeometry) => void; onPreview: (next?: SiteGeometry) => void }) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<SiteGeometry>();
  const [undo, setUndo] = useState<{ value?: SiteGeometry }>();
  const gesture = useRef<Gesture | null>(null);
  const current = preview ?? value ?? DEFAULT_SITE_GEOMETRY;
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * 100 / Math.max(1, rect.width), y: (event.clientY - rect.top) * SITE_GEOMETRY_HEIGHT / Math.max(1, rect.height) };
  };
  function commit(next?: SiteGeometry) {
    setUndo({ value });
    onChange(next);
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (disabled || !event.isPrimary || event.button !== 0) return;
    const { x, y } = point(event);
    const target = event.target as HTMLElement;
    const mode = target.closest('[data-geometry-handle]') ? 'resize' : target.closest('[data-geometry-rectangle]') ? 'move' : 'draw';
    gesture.current = { pointerId: event.pointerId, mode, x, y, initial: current };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function nextRect(event: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    const { x, y } = point(event);
    const dx = x - g.x, dy = y - g.y;
    if (g.mode === 'move') return normalizeSiteGeometry({ ...g.initial, x: g.initial.x + dx, gap: g.initial.gap + dy });
    if (g.mode === 'resize') return normalizeSiteGeometry({ ...g.initial, width: Math.min(100 - g.initial.x, g.initial.width + dx), height: g.initial.height + dy });
    const width = Math.min(100, Math.max(60, Math.abs(dx)));
    return normalizeSiteGeometry({ x: Math.min(x, g.x), gap: Math.min(y, g.y), width, height: Math.abs(dy) });
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    const p = point(event), next = nextRect(event);
    gesture.current = null;
    setPreview(undefined);
    onPreview(undefined);
    if (next && (Math.abs(p.x - g.x) > 1 || Math.abs(p.y - g.y) > 4)) commit(next);
  }
  return (
    <div className="site-draw-geometry">
      <p>{t('siteDraw.instructions', 'Draw in the empty area, drag the rectangle to move it, or pull its corner to resize. Content grows vertically when needed.')}</p>
      <small>{t('siteDraw.readable', 'Narrow screens keep a readable width. See the live component below.')}</small>
      <div className="site-draw-pad" data-testid="site-draw-pad" onPointerDown={start} onPointerMove={event => { const next = nextRect(event); if (next) { setPreview(next); onPreview(next); } }}
        onPointerUp={end} onPointerCancel={() => { gesture.current = null; setPreview(undefined); onPreview(undefined); }} onLostPointerCapture={() => { gesture.current = null; setPreview(undefined); onPreview(undefined); }}>
        {(value || preview) && <div className="site-draw-rectangle" data-geometry-rectangle style={{ left: geometryStyle(current)?.marginLeft, width: geometryStyle(current)?.width, top: `${current.gap * 100 / SITE_GEOMETRY_HEIGHT}%`, height: `${current.height * 100 / SITE_GEOMETRY_HEIGHT}%` }}>
          <span>{label}<br />{current.width}% × {current.height}px</span><span className="site-draw-handle" data-geometry-handle aria-hidden="true">↘</span>
        </div>}
      </div>
      <div className="site-draw-actions">
        <button type="button" disabled={disabled || !undo} onClick={() => { onChange(undo?.value); setUndo(undefined); }}>{t('siteDraw.undo', 'Undo')}</button>
        <button type="button" disabled={disabled || !value} onClick={() => commit(undefined)}>{t('siteDraw.auto', 'Automatic layout')}</button>
        <button type="button" onClick={() => {
          const bar = document.getElementById('site-builder-publishing');
          bar?.scrollIntoView({ block: 'start' });
          document.getElementById('site-builder-preview')?.focus({ preventScroll: true });
        }}>{t('siteDraw.publishControls', 'Save and preview')}</button>
      </div>
      <details className="site-draw-dimensions">
        <summary>{t('siteDraw.dimensions', 'Exact dimensions')}</summary>
      <div className="site-draw-fields">
        {([
          ['x', t('siteDraw.left', 'Left (%)'), 0, 40],
          ['width', t('siteDraw.width', 'Width (%)'), 60, 100],
          ['gap', t('siteDraw.space', 'Space above (px)'), 0, 160],
          ['height', t('siteDraw.height', 'Min. height (px)'), 96, 640],
        ] as const).map(([key, label, min, max]) => (
          <label key={key}>{label}<input type="number" min={min} max={max} value={current[key]} disabled={disabled}
            onChange={event => commit(normalizeSiteGeometry({ ...current, [key]: Number(event.target.value) }))} /></label>
        ))}
      </div>
      </details>
    </div>
  );
}
