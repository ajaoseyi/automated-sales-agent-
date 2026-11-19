"use client";
import { useEffect, useId, useRef, useState } from "react";

/**
 * Small "i" button that reveals help text. Opens on hover, keyboard focus or
 * tap; closes on Escape, blur or a click outside.
 */
export function InfoTip(props: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && (setOpen(false), setPinned(false));
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && (setOpen(false), setPinned(false));
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <span ref={ref} className="infotip" onMouseEnter={() => setOpen(true)} onMouseLeave={() => !pinned && setOpen(false)}>
      <button
        type="button"
        className="infotip-btn"
        aria-label={props.label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => {
          setPinned(!pinned);
          setOpen(!pinned);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => !pinned && setOpen(false)}
      >
        i
      </button>
      {open && (
        <span role="tooltip" id={id} className="infotip-pop">
          {props.children}
        </span>
      )}
    </span>
  );
}
