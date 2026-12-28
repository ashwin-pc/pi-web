import { requiredElement, type AppElements } from "../../app/elements.js";
import { focusIfKeyboardFriendly } from "../../app/focus.js";
import { installPanel } from "./panel.js";
import { installStage } from "./stage.js";

/** The drawer owns emptiness. Neither the scene nor the composer infers it from a session ID. */
export function createNewSessionView(elements: AppElements, syncComposer: () => void) {
  const chooser = elements.emptyCwdChooserEl;
  const button = requiredElement<HTMLButtonElement>("#sessionBackground");
  const scene = requiredElement<HTMLElement>("#sessionScene");
  let panel: ReturnType<typeof installPanel> | undefined;

  function install() {
    // The first settings render can report reduced motion synchronously.
    let motionSupported = true;
    const render = installStage({
      scene,
      chooser,
      isPanelOpen: () => panel?.isOpen() ?? false,
      onSupport(supported) {
        motionSupported = supported;
        panel?.setMotionSupported(supported);
      },
    });
    const controls = installPanel({
      button,
      chooser,
      update(style, mode, photo) {
        chooser.classList.toggle("hideSessionAvatar", !style.mascot);
        render(style, mode, photo);
      },
      restoreFocus() {
        if (!chooser.hidden && !focusIfKeyboardFriendly(elements.promptEl, { preventScroll: true })) {
          button.focus({ preventScroll: true });
        }
      },
    });
    controls.setMotionSupported(motionSupported);
    return controls;
  }

  return (empty: boolean) => {
    syncComposer();
    if (!empty) return;
    panel ??= install();
    // Don't steal focus from a search field, a modal, or another task during hydration.
    const active = document.activeElement;
    if (
      active === document.body ||
      active === elements.sessionNewButton ||
      active === elements.newSessionHeaderButton ||
      active?.closest(".actionLauncher, .sessionBarTab")
    ) {
      focusIfKeyboardFriendly(elements.promptEl, { preventScroll: true });
    }
  };
}
