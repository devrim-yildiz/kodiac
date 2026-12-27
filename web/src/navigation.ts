import { useEffect, useRef } from "react";

/**
 * Keeps the browser history in step with what is on screen, so the Back button and the
 * back gesture on a phone close a page instead of leaving Kodiac.
 *
 * `key` names the visible page and becomes the address (`#/movie/42`). `restore` puts a
 * page back; it returns false when the viewer decides to stay. `own` tells that the page
 * closed by itself and nobody pressed Back.
 */
export function useHistory<View>(
  key: string,
  view: View,
  restore: (view: View, own: boolean) => boolean,
) {
  const stack = useRef<{ key: string; view: View }[]>([]);
  const position = useRef(-1);
  const travelling = useRef(false);
  const returning = useRef(false);
  const latest = useRef(restore);
  latest.current = restore;
  useEffect(() => {
    if (position.current < 0) {
      stack.current = [{ key, view }];
      position.current = 0;
      history.replaceState({ n: 0 }, "", `#/${key}`);
      return;
    }
    const current = stack.current[position.current];
    if (current.key === key) {
      current.view = view;
      travelling.current = false;
      return;
    }
    if (travelling.current) {
      travelling.current = false;
      return;
    }
    // Closing a page returns to the entry it was opened from.
    if (stack.current[position.current - 1]?.key === key) {
      // Renders before the browser answers must not go back a second time.
      if (!returning.current) {
        returning.current = true;
        history.back();
      }
      return;
    }
    position.current++;
    stack.current = [
      ...stack.current.slice(0, position.current),
      { key, view },
    ];
    history.pushState({ n: position.current }, "", `#/${key}`);
  });
  useEffect(() => {
    const travel = (event: PopStateEvent) => {
      const own = returning.current;
      returning.current = false;
      const n = Number(event.state?.n);
      const target = stack.current[n];
      if (!target) return;
      const before = position.current;
      position.current = n;
      travelling.current = true;
      if (!latest.current(target.view, own)) {
        travelling.current = false;
        position.current = before;
        history.pushState(
          { n: before },
          "",
          `#/${stack.current[before]?.key ?? ""}`,
        );
      }
    };
    window.addEventListener("popstate", travel);
    return () => window.removeEventListener("popstate", travel);
  }, []);
}
