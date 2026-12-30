/**
 * Keyboard focus in a list that is drawn again.
 *
 * Drawing a list again replaces its elements, and the browser drops focus when the focused element goes. The list is
 * drawn again for reasons the user did not cause, such as another session starting to run, so without this a keyboard
 * user loses their place at random.
 *
 * Call it before drawing, and call what it returns afterwards. Focus goes back to the control that stands where the old
 * one stood: the same control in the same row. A row is an element with `data-session-id` or `data-focus-scope`; a
 * control outside any row belongs to the list itself. A control is known by a class that no other control in its row has.
 */
const ROW = "[data-session-id], [data-focus-scope]";

export function keepFocusAcrossRedraw(list: HTMLElement): () => void {
  const nothing = () => {};
  const focused = document.activeElement as HTMLElement | null;
  if (!focused || focused === list || !list.contains(focused)) return nothing;

  const rowOf = (element: Element) => { const row = element.closest<HTMLElement>(ROW); return row && row !== list && list.contains(row) ? row : undefined; };
  /** The controls with this class that belong to this row itself, or to the list when there is no row. */
  const controls = (row: HTMLElement | undefined, name: string) => [...(row || list).querySelectorAll<HTMLElement>(`.${CSS.escape(name)}`)].filter(element => rowOf(element) === row);

  const row = rowOf(focused);
  const name = [...focused.classList].find(candidate => controls(row, candidate).length === 1);
  if (!name) return nothing;
  const rowSelector = !row ? undefined
    : row.dataset.sessionId !== undefined ? `[data-session-id="${CSS.escape(row.dataset.sessionId)}"]`
    : `[data-focus-scope="${CSS.escape(row.dataset.focusScope || "")}"]`;

  return () => {
    // Only when the redraw dropped focus: if it, or anything else, put focus somewhere on purpose, that stands.
    if (document.activeElement && document.activeElement !== document.body) return;
    const rows = rowSelector ? [...list.querySelectorAll<HTMLElement>(rowSelector)] : [undefined];
    if (rows.length !== 1) return;
    const [control, ...others] = controls(rows[0], name);
    if (control && others.length === 0) control.focus({ preventScroll: true });
  };
}
