import React from 'react';
import { fontSize, radius, spacing, type Palette } from '@portalgems/core';

export function Card({ c, children }: { c: Palette; children: React.ReactNode }) {
  return (
    <div
      style={{
        background: c.surface,
        border: `1px solid ${c.border}`,
        borderRadius: radius.lg,
        padding: spacing(5),
        display: 'flex',
        flexDirection: 'column',
        gap: spacing(3),
      }}>
      {children}
    </div>
  );
}

export function Title({
  c,
  children,
  onBack,
  right,
}: {
  c: Palette;
  children: React.ReactNode;
  onBack?: () => void;
  /** At the other end of the heading, on a page that has a way back. */
  right?: React.ReactNode;
}) {
  const heading = (
    <h1
      style={{
        color: c.text,
        fontSize: fontSize.title,
        fontWeight: 700,
        margin: 0,
        overflowWrap: 'anywhere',
        flex: right ? 1 : undefined,
      }}>
      {children}
    </h1>
  );
  if (!onBack) return heading;
  return (
    // Stays at the top while the page scrolls under it, so the way back is
    // always in reach on a long page. The negative margins take it out to
    // the window's edges through the page's padding (spacing(6), in App),
    // and its own padding puts the content back where it was; the opaque
    // background is what the page scrolls behind.
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: spacing(2),
        position: 'sticky',
        top: 0,
        zIndex: 10,
        background: c.background,
        margin: `-${spacing(6)}px -${spacing(6)}px 0`,
        padding: `${spacing(4)}px ${spacing(6)}px ${spacing(3)}px`,
      }}>
      <button
        type="button"
        onClick={onBack}
        title="Back"
        aria-label="Back"
        style={{
          cursor: 'pointer',
          display: 'inline-flex',
          color: c.text,
          background: 'transparent',
          border: 'none',
          padding: 0,
          borderRadius: radius.md,
        }}>
        <svg
          width={28}
          height={28}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeLinejoin="round">
          <path d="M19 12H5" />
          <path d="M12 19l-7-7 7-7" />
        </svg>
      </button>
      {heading}
      {right}
    </div>
  );
}

export function Subtitle({ c, children }: { c: Palette; children: React.ReactNode }) {
  return (
    <h2 style={{ color: c.text, fontSize: fontSize.subtitle, fontWeight: 600, margin: 0 }}>
      {children}
    </h2>
  );
}

export function Muted({ c, children }: { c: Palette; children: React.ReactNode }) {
  return (
    <p style={{ color: c.textMuted, fontSize: fontSize.body, lineHeight: 1.4, margin: 0 }}>
      {children}
    </p>
  );
}

/**
 * What makes an element that is not a `<button>` behave like one from the
 * keyboard: it takes focus with Tab, and Enter or Space presses it. For the
 * rows that are laid out as `div`s - a setting's choices, a switch.
 */
export function pressable(onPress: () => void, role: string = 'button') {
  return {
    role,
    tabIndex: 0,
    onClick: onPress,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onPress();
      }
    },
  };
}

const buttonBase: React.CSSProperties = {
  borderRadius: radius.md,
  padding: `${spacing(3)}px ${spacing(4)}px`,
  fontSize: fontSize.body,
  fontWeight: 600,
  cursor: 'pointer',
  width: '100%',
};

export function PrimaryButton({
  c,
  label,
  onClick,
  disabled,
}: {
  c: Palette;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        ...buttonBase,
        background: c.primary,
        color: c.onPrimary,
        border: 'none',
        opacity: disabled ? 0.45 : 1,
      }}>
      {label}
    </button>
  );
}

export function GhostButton({
  c,
  label,
  onClick,
  danger,
}: {
  c: Palette;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      style={{
        ...buttonBase,
        background: 'transparent',
        color: danger ? c.danger : c.text,
        border: `1px solid ${c.border}`,
      }}>
      {label}
    </button>
  );
}

export function ProgressBar({ c, pct }: { c: Palette; pct: number }) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div style={{ height: 10, borderRadius: 5, background: c.codeBg, overflow: 'hidden' }}>
      <div
        style={{
          height: '100%',
          width: `${clamped}%`,
          background: c.primary,
          borderRadius: 5,
          transition: 'width 120ms linear',
        }}
      />
    </div>
  );
}

export function CodeBox({ c, code }: { c: Palette; code: string }) {
  return (
    <div
      style={{
        background: c.codeBg,
        borderRadius: radius.md,
        padding: `${spacing(4)}px ${spacing(3)}px`,
        textAlign: 'center',
      }}>
      <span
        style={{
          color: c.text,
          fontFamily: 'monospace',
          fontSize: fontSize.code,
          fontWeight: 700,
          userSelect: 'all',
        }}>
        {code}
      </span>
    </div>
  );
}

export function Dropdown({
  c,
  value,
  options,
  onChange,
}: {
  c: Palette;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Handled here: App's Escape, which leaves the page, must not also
        // act on the key that only meant to close this list.
        e.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const selected = options.find((o) => o.value === value);

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing(2),
          width: '100%',
          boxSizing: 'border-box',
          border: `1px solid ${open ? c.primary : c.border}`,
          background: c.background,
          color: c.text,
          borderRadius: radius.md,
          padding: `${spacing(2.5)}px ${spacing(3)}px`,
          fontSize: fontSize.body,
          cursor: 'pointer',
          textAlign: 'left',
        }}>
        <span>{selected?.label ?? value}</span>
        <svg
          width={18}
          height={18}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{
            color: c.textMuted,
            flexShrink: 0,
            transform: open ? 'rotate(180deg)' : 'none',
            transition: 'transform 120ms ease',
          }}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open ? (
        <div
          role="listbox"
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            right: 0,
            zIndex: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            padding: spacing(1),
            background: c.surface,
            border: `1px solid ${c.border}`,
            borderRadius: radius.md,
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.18)',
            maxHeight: 280,
            overflowY: 'auto',
          }}>
          {options.map((o) => {
            const active = o.value === value;
            return (
              <div
                key={o.value}
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                onMouseEnter={(e) => {
                  if (!active) e.currentTarget.style.background = c.codeBg;
                }}
                onMouseLeave={(e) => {
                  if (!active) e.currentTarget.style.background = 'transparent';
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: `${spacing(2)}px ${spacing(2.5)}px`,
                  borderRadius: radius.sm,
                  cursor: 'pointer',
                  color: c.text,
                  fontSize: fontSize.body,
                  background: active ? c.codeBg : 'transparent',
                }}>
                <span>{o.label}</span>
                {active ? (
                  <span style={{ color: c.primary, fontWeight: 700 }}>✓</span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function TextArea({
  c,
  value,
  onChange,
  placeholder,
  autoFocus,
  onSubmit,
}: {
  c: Palette;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  /** Ctrl+Enter (Cmd+Enter on a Mac). Enter alone is a new line. */
  onSubmit?: () => void;
}) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && onSubmit) {
          e.preventDefault();
          onSubmit();
        }
      }}
      placeholder={placeholder}
      autoFocus={autoFocus}
      rows={6}
      style={{
        border: `1px solid ${c.border}`,
        borderRadius: radius.md,
        padding: spacing(3),
        fontSize: fontSize.body,
        fontFamily: 'inherit',
        background: c.background,
        color: c.text,
        width: '100%',
        boxSizing: 'border-box',
        resize: 'vertical',
      }}
    />
  );
}

/** A received message. Selectable and wrapped, because the whole value of a
 *  message is being able to read it and take it somewhere else. */
export function MessageBox({ c, text }: { c: Palette; text: string }) {
  return (
    <div
      style={{
        background: c.codeBg,
        borderRadius: radius.md,
        padding: spacing(3),
        color: c.text,
        fontSize: fontSize.body,
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere',
        userSelect: 'text',
        maxHeight: 320,
        overflowY: 'auto',
      }}>
      {text}
    </div>
  );
}

export function TextInput({
  c,
  value,
  onChange,
  onBlur,
  onEnter,
  placeholder,
  autoFocus,
  // URLs and codes read better fixed-width, ordinary prose does not - a
  // device name is prose.
  monospace = true,
}: {
  c: Palette;
  value: string;
  onChange: (v: string) => void;
  onBlur?: () => void;
  /** Enter in the field. Without one, Enter leaves the field, which is
   *  what commits a value that is saved on blur. */
  onEnter?: () => void;
  placeholder: string;
  autoFocus?: boolean;
  monospace?: boolean;
}) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      autoFocus={autoFocus}
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (onEnter) onEnter();
        else e.currentTarget.blur();
      }}
      placeholder={placeholder}
      spellCheck={false}
      style={{
        border: `1px solid ${c.border}`,
        borderRadius: radius.md,
        padding: spacing(3),
        fontSize: fontSize.body,
        fontFamily: monospace ? 'monospace' : undefined,
        background: c.background,
        color: c.text,
        width: '100%',
        boxSizing: 'border-box',
      }}
    />
  );
}
