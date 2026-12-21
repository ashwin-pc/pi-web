import { contributedShortcutBinding, shortcutLabel, type Shortcut } from "./shortcuts.js";
import { activeCapturePhase, finishActiveCapture, type ComposerCaptureDescriptor } from "../composer/composerCapture.js";
import { contributionShortcutId, readContributionShortcuts, type ContributionShortcut } from "../../server/shared/contributionShortcuts.js";

/** A contribution as the server published it; `shortcuts` is not trusted until read. */
type Declared<T> = Omit<T, "shortcuts"> & { shortcuts?: unknown };
export type ContributedCapture = Declared<ComposerCaptureDescriptor>;
export type ContributedPanel = { key: string; label: string; shortcuts?: unknown };

export type ExtensionShortcutDeps = {
  /** pi-web's own shortcuts; their keys cannot be taken over. */
  coreShortcuts: Shortcut[];
  groups: { composer: string; comments: string; panels: string };
  conditions: {
    inConversation: () => boolean;
    canDictateIntoComposer: (event?: KeyboardEvent) => boolean;
    canDictateSelection: () => boolean;
    canDictateFocusedComment: () => boolean;
  };
  startCaptureInComposer: (captureKey: string) => void;
  startCaptureOnSelection: (captureKey: string) => void;
  startCaptureInFocusedComment: (captureKey: string) => void;
  togglePanel: (panelKey: string) => void;
};

/**
 * Keys that extensions declare for their own contributions. The extension
 * chooses the key; what a key does is fixed here by the kind of contribution.
 * A key that pi-web uses, or that an earlier contribution took, is ignored.
 * A contribution with no key in effect is still listed in the action search.
 */
export function createExtensionShortcuts(deps: ExtensionShortcutDeps) {
  const coreIds = new Set(deps.coreShortcuts.filter((shortcut) => shortcut.key).map(contributionShortcutId));
  const warned = new Set<string>();
  let captures: ComposerCaptureDescriptor[] = [];
  let panels: Array<{ key: string; label: string; shortcuts: ContributionShortcut[] }> = [];
  let cache: Shortcut[] | undefined;

  function claim(declared: unknown, taken: Set<string>, owner: string) {
    return readContributionShortcuts(declared).filter((shortcut) => {
      const id = contributionShortcutId(shortcut);
      if (!taken.has(id)) { taken.add(id); return true; }
      // The contributions are resolved again on every session update; say it once.
      if (!warned.has(`${owner}\n${id}`)) {
        warned.add(`${owner}\n${id}`);
        console.warn(`pi-web: shortcut ${id} declared by ${owner} is already in use and was ignored.`);
      }
      return false;
    });
  }

  function build(): Shortcut[] {
    const binding = (shortcut?: ContributionShortcut) => shortcut ? contributedShortcutBinding(shortcut) : {};
    const orKeyless = (shortcuts: ContributionShortcut[]) => shortcuts.length ? shortcuts : [undefined];
    const finish: Shortcut[] = [];
    const actions: Shortcut[] = [];
    for (const capture of captures) {
      const shortcuts = capture.shortcuts || [];
      // The words after the name tell the three actions apart, so a long name gives way to them.
      const fullName = (capture.label || capture.title).trim();
      const name = fullName.length > 24 ? `${fullName.slice(0, 23).trimEnd()}…` : fullName;
      // A recording in progress owns these keys before they can start another.
      shortcuts.forEach((shortcut, index) => finish.push({
        id: `capture.finish:${capture.key}:${index}`,
        ...binding(shortcut),
        when: () => activeCapturePhase() === "recording",
        run: () => finishActiveCapture(),
      }));
      orKeyless(shortcuts).forEach((shortcut, index) => actions.push({
        id: `capture.composer:${capture.key}:${index}`,
        ...binding(shortcut),
        description: `${name} (again to finish)`,
        group: deps.groups.composer,
        when: ({ event }) => deps.conditions.canDictateIntoComposer(event),
        run: () => deps.startCaptureInComposer(capture.key),
      }, {
        id: `capture.selection:${capture.key}:${index}`,
        ...binding(shortcut),
        description: `${name} on selection`,
        group: deps.groups.comments,
        when: deps.conditions.canDictateSelection,
        run: () => deps.startCaptureOnSelection(capture.key),
      }));
      // Only a chord can be pressed from inside the comment editor.
      orKeyless(shortcuts.filter((shortcut) => shortcut.mod)).forEach((shortcut, index) => actions.push({
        id: `capture.comment:${capture.key}:${index}`,
        ...binding(shortcut),
        description: `${name} into open comment`,
        group: deps.groups.comments,
        when: () => !deps.conditions.canDictateSelection() && deps.conditions.canDictateFocusedComment(),
        run: () => deps.startCaptureInFocusedComment(capture.key),
      }));
    }
    for (const panel of panels) {
      orKeyless(panel.shortcuts).forEach((shortcut, index) => actions.push({
        id: `panel:${panel.key}:${index}`,
        ...binding(shortcut),
        description: panel.label,
        group: deps.groups.panels,
        when: deps.conditions.inConversation,
        run: () => deps.togglePanel(panel.key),
      }));
    }
    return [...finish, ...actions];
  }

  return {
    /**
     * Take the active session's contributions and decide which declared keys
     * are in effect: one pass, captures first, then panels. Returns the
     * captures with only those keys, and the key to show for each panel.
     */
    resolve(contributedCaptures: ContributedCapture[], contributedPanels: ContributedPanel[]) {
      const taken = new Set(coreIds);
      captures = contributedCaptures.map((entry) => ({ ...entry, shortcuts: claim(entry.shortcuts, taken, entry.key) }));
      panels = contributedPanels.map((entry) => ({ key: entry.key, label: entry.label, shortcuts: claim(entry.shortcuts, taken, entry.key) }));
      cache = undefined;
      return {
        captures,
        panelHints: Object.fromEntries(panels.flatMap((panel) => panel.shortcuts[0] ? [[panel.key, shortcutLabel(contributedShortcutBinding(panel.shortcuts[0]))]] : [])) as Record<string, string>,
      };
    },
    shortcuts: () => cache ||= build(),
    hasCaptures: () => captures.length > 0,
  };
}

export type ExtensionShortcuts = ReturnType<typeof createExtensionShortcuts>;
