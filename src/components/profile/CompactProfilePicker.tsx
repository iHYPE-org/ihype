'use client';

import './compact-profile-picker.css';

/** Native choice remains the actual control. Its visible face wraps the full
 * selected identity rather than clipping a long profile name in Safari. */
export function CompactProfilePicker({ label, value, selectedLabel, options, onChange, disabled = false }: {
  label: string; value: string; selectedLabel?: string; options: readonly { value: string; label: string }[];
  onChange: (value: string) => void; disabled?: boolean;
}) {
  const selected = options.find(option => option.value === value);
  return <label className="compact-profile-picker" data-disabled={disabled}>
    <span className="sr-only">{label}</span>
    <span className="compact-profile-name" aria-hidden="true">{selectedLabel ?? selected?.label ?? label}</span>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m7 10 5-5 5 5m-10 4 5 5 5-5"/></svg>
    <select className="compact-profile-native" value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>;
}
