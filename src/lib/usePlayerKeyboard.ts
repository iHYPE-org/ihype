'use client';

import { useEffect, type RefObject } from 'react';

/**
 * Registers global keyboard shortcuts for the media player.
 * Must be called inside a Client Component / hook context.
 *
 * Shortcuts (skipped when focus is in an editable or interactive control):
 *   Space     → toggle play/pause
 *   ←         → seek back 10 s
 *   →         → seek forward 10 s
 *   N         → skip to next track
 *   P         → skip to previous track (or restart if >4 s in)
 *   M         → toggle mute
 */
export function usePlayerKeyboard(
  audioRef: RefObject<HTMLAudioElement | null>,
  handlers: {
    togglePlayPause: () => void;
    skipNext: () => void;
    skipPrevious: () => void;
    toggleMute: () => void;
    setCurrentTime: (t: number) => void;
  },
) {
  const { togglePlayPause, skipNext, skipPrevious, toggleMute, setCurrentTime } = handlers;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Let native/ARIA controls own their keyboard input (including Space
      // on buttons and disclosures). The target may be an SVG inside one.
      // Do not use tabindex alone: focusable content still supports shortcuts.
      const target = e.target;
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (target instanceof Element && (
        (target instanceof HTMLElement && target.isContentEditable)
        || target.closest('button, a[href], input, textarea, select, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="listbox"], [role="option"], [role="slider"], [role="spinbutton"], [role="treeitem"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="scrollbar"], [role="gridcell"]')
      )) return;

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        const a = audioRef.current;
        if (a) { a.currentTime = Math.max(0, a.currentTime - 10); setCurrentTime(a.currentTime); }
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        const a = audioRef.current;
        if (a && Number.isFinite(a.duration)) { a.currentTime = Math.min(a.duration, a.currentTime + 10); setCurrentTime(a.currentTime); }
      } else if (e.code === 'KeyN') {
        e.preventDefault();
        skipNext();
      } else if (e.code === 'KeyP') {
        e.preventDefault();
        const a = audioRef.current;
        if (a && a.currentTime > 4) { a.currentTime = 0; setCurrentTime(0); return; }
        skipPrevious();
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        toggleMute();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [audioRef, togglePlayPause, skipNext, skipPrevious, toggleMute, setCurrentTime]);
}
