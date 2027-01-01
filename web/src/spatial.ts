// Arrow keys move the focus to the nearest thing in that direction, for a TV remote or a
// keyboard on the sofa. Fields, menus and tabs keep their own arrow keys.
const TARGETS =
  'button:not(:disabled),a[href],input,select,summary,[tabindex="0"]';
const OWN_KEYS =
  'input,select,textarea,[contenteditable],[role="menu"],[role="slider"],[role="listbox"]';

/** The candidate that is closest ahead; drifting sideways costs more than distance. */
export function nearest(
  from: DOMRect,
  direction: string,
  candidates: { box: DOMRect }[],
) {
  const vertical = direction === "ArrowUp" || direction === "ArrowDown";
  const sign = direction === "ArrowDown" || direction === "ArrowRight" ? 1 : -1;
  let best = -1;
  let cost = Infinity;
  candidates.forEach(({ box }, index) => {
    const ahead = vertical
      ? sign > 0
        ? box.top - from.bottom
        : from.top - box.bottom
      : sign > 0
        ? box.left - from.right
        : from.left - box.right;
    // Touching or slightly overlapping neighbours still count as ahead.
    const slack = Math.min(vertical ? from.height : from.width, 24) / 2;
    if (ahead < -slack) return;
    const aside = vertical
      ? Math.max(0, box.left - from.right, from.left - box.right)
      : Math.max(0, box.top - from.bottom, from.top - box.bottom);
    if (!vertical && aside > 0) return;
    const offset = vertical
      ? Math.abs(box.left - from.left)
      : Math.abs((box.top + box.bottom) / 2 - (from.top + from.bottom) / 2);
    const total = Math.max(0, ahead) + aside * 2 + offset * 0.3;
    if (total < cost) {
      cost = total;
      best = index;
    }
  });
  return best;
}
export function onArrow(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    !event.key.startsWith("Arrow")
  )
    return;
  const active = document.activeElement as HTMLElement | null;
  const focused = active && active !== document.body ? active : null;
  const sideways = event.key === "ArrowLeft" || event.key === "ArrowRight";
  // Without a focus the vertical arrows scroll the page, as everywhere else.
  if (!focused && !sideways) return;
  if (focused?.closest(OWN_KEYS)) return;
  if (sideways && focused?.closest('[role="tablist"]')) return;
  // The open player has its own keys.
  if (document.querySelector(".player.is-active.is-expanded")) return;
  const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
  const scope = dialogs[dialogs.length - 1] || document.body;
  const candidates = [...scope.querySelectorAll<HTMLElement>(TARGETS)]
    .filter(
      (element) =>
        element !== focused &&
        !element.classList.contains("shelf-arrow") &&
        element.checkVisibility({ visibilityProperty: true }),
    )
    .map((element) => ({ element, box: element.getBoundingClientRect() }));
  if (!focused) {
    const first = candidates.find(
      ({ element, box }) =>
        box.top >= 0 &&
        box.bottom <= innerHeight &&
        element.closest("main, [role=dialog]"),
    );
    if (!first) return;
    event.preventDefault();
    first.element.focus();
    return;
  }
  const target =
    candidates[nearest(focused.getBoundingClientRect(), event.key, candidates)];
  if (!target) return;
  event.preventDefault();
  target.element.focus({ preventScroll: true });
  target.element.scrollIntoView({
    block: "nearest",
    inline: "nearest",
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth",
  });
}
