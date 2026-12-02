// Viewport-anchored sheets (v80 photo-sheet fix).
//
// Root cause, proven in a headless-Chromium repro (see
// scripts/test-photo-sheet.mjs): every tab's view renders inside
// `.view-anim`, whose entrance animation is `fadeUp … ease both`.
// A fill-forwards animation that animates `transform` leaves the
// element with a computed transform of `matrix(1, 0, 0, 1, 0, 0)`
// — the identity, but still a *non-none* transform — forever, and a
// non-none transform on an ancestor makes that ancestor the
// containing block for `position: fixed` descendants. So a sheet
// rendered inside a view (the "Photo required" dialog in the Cars
// view, the rankings picker, the add-car form, the recognition
// warning) was positioned against the whole tall view instead of
// the viewport: `fixed inset-0` spanned the full list height and
// `items-end` parked the sheet at the very bottom of it, below the
// visible screen, until Anthony scrolled down to find it.
//
// The fix is structural: every bottom sheet / dialog renders
// through SheetPortal, i.e. `createPortal(…, document.body)`, so
// no sheet is ever a descendant of an animated view (or of any
// future transformed ancestor). The same component also locks page
// scroll while any sheet is open, so the list can't slide away
// underneath the sheet. Nested sheets (a warning inside the photo
// dialog) share one lock: the page unlocks only when the last open
// sheet leaves.
//
// The ancestor side is fixed too (theme.css): the `fadeUp` `to`
// keyframe and closing brace had drifted ~175 lines below the
// `from`, swallowing the scan-viewfinder styles, and the `both`
// fill is now `backwards`, so a finished entrance no longer leaves
// a transform behind.
import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

// One shared page-scroll lock for all open sheets. The count is
// what makes nesting safe: a warning dialog inside the photo dialog
// locks twice and unlocks twice, and the page only scrolls again
// once the count is back to zero.
let sheetLockCount = 0;
let savedBodyOverflow = "";
let savedRootOverflow = "";

export function lockSheetScroll(): void {
  if (sheetLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    savedRootOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
  }
  sheetLockCount += 1;
}

export function unlockSheetScroll(): void {
  sheetLockCount = Math.max(0, sheetLockCount - 1);
  if (sheetLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
    document.documentElement.style.overflow = savedRootOverflow;
  }
}

export function useSheetScrollLock(): void {
  useEffect(() => {
    lockSheetScroll();
    return () => unlockSheetScroll();
  }, []);
}

// Render a bottom sheet / dialog as a direct child of <body>, so its
// `fixed inset-0` backdrop always covers the viewport — wherever the
// user is scrolled to — and page scroll locks while it is open.
export function SheetPortal({ children }: { children: ReactNode }) {
  useSheetScrollLock();
  return createPortal(children, document.body);
}
