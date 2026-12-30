/** Escape text for safe interpolation into HTML. */
export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

/** Parse a numeric form field. Blank or malformed input returns null. */
export function parseNumberInput(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/** Render a number for an <input type="number"> value attribute. */
export function numberToInput(value: number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

const dialogBackdropStart = new WeakMap<HTMLDialogElement, EventTarget | null>();

/**
 * Track where a pointer press started so a mobile keyboard resize cannot turn
 * a tap on an input into a false backdrop click and close the dialog.
 */
export function guardDialogBackdrop(dialog: HTMLDialogElement): void {
  dialog.addEventListener('pointerdown', (event) => {
    dialogBackdropStart.set(dialog, event.target);
  });
}

export function isDialogBackdropClick(dialog: HTMLDialogElement, event: Event): boolean {
  return event.target === dialog && dialogBackdropStart.get(dialog) === dialog;
}

/** Scroll an element into view below the sticky header. */
export function scrollToElement(element: Element | null): void {
  if (!element) return;
  element.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    block: 'start',
  });
}
