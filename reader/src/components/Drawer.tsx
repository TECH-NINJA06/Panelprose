"use client";

import { useEffect, useRef } from "react";
import { IconClose } from "./Icons";

interface Props {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  ariaLabel: string;
  testId?: string;
  width?: string;
  side?: "right" | "left";
  children: React.ReactNode;
  toolbar?: React.ReactNode;
}

/** Slide-in side panel with a light backdrop, Esc to close and focus moved inside. */
export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  ariaLabel,
  testId,
  width = "max-w-md",
  side = "right",
  children,
  toolbar,
}: Props) {
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    panelRef.current?.focus({ preventScroll: true });
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <>
      <div
        className="pp-backdrop fixed inset-0 z-30 bg-black/15"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        ref={panelRef}
        tabIndex={-1}
        aria-label={ariaLabel}
        data-testid={testId}
        className={`pp-drawer fixed inset-y-0 ${side === "right" ? "right-0 border-l" : "left-0 border-r"} z-40 flex w-full ${width} flex-col border-[var(--pp-border)] bg-[var(--pp-bg)] font-sans text-[var(--pp-fg)] shadow-2xl outline-none`}
        data-side={side}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--pp-border)] px-5 pb-3.5 pt-4">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
            {subtitle && <div className="mt-0.5 text-[12px] text-[var(--pp-muted)]">{subtitle}</div>}
          </div>
          <button type="button" onClick={onClose} className="pp-iconbtn -mr-2" aria-label={`Close ${ariaLabel}`}>
            <IconClose size={16} />
          </button>
        </div>
        {toolbar && <div className="border-b border-[var(--pp-border)] px-5 py-2.5">{toolbar}</div>}
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </aside>
    </>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: React.ReactNode; disabled?: boolean; title?: string; testId?: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg border border-[var(--pp-border)] bg-[var(--pp-surface)] p-0.5 text-[12px]">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          disabled={o.disabled}
          title={o.title}
          data-testid={o.testId}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`pp-focusable rounded-md px-3 py-1 font-medium transition-colors disabled:opacity-40 ${
            value === o.value
              ? "bg-[var(--pp-surface-2)] text-[var(--pp-fg)] shadow-sm"
              : "text-[var(--pp-muted)] hover:text-[var(--pp-fg)]"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
