import { el, iconButton } from "./dom.js";
import { parentPath } from "./fileKinds.js";

/** Where Browse is, and the way to somewhere else: up, home, the session's folder, and every folder on the way. */
export function createPlacesBar(container: HTMLElement, options: { open: (path: string) => void; folder: () => string; sessionFolder: () => string }) {
  const { open, folder, sessionFolder } = options;
  const crumbs = el("nav", "filesCrumbs");
  crumbs.setAttribute("aria-label", "Folder");
  const up = iconButton("up", "Up one folder", () => open(parentPath(folder())));
  container.append(up, iconButton("home", "Home folder", () => open("~")), iconButton("place", "Session’s folder", () => open(sessionFolder())), crumbs);
  let shown: string | undefined;
  return {
    render() {
      const current = folder();
      if (shown === current) return;
      shown = current;
      const absolute = current.startsWith("/");
      up.disabled = !absolute || current === "/";
      const parts = current.split("/").filter(Boolean);
      const crumb = (label: string, path: string) => {
        const item = el("button", "", label);
        item.title = path;
        if (path === current) item.setAttribute("aria-current", "true");
        item.addEventListener("click", () => open(path));
        return item;
      };
      crumbs.replaceChildren(...(absolute ? [crumb("/", "/")] : []), ...parts.flatMap((part, index) => [
        ...(index ? [el("span", "", "/")] : []), crumb(part, `${absolute ? "/" : ""}${parts.slice(0, index + 1).join("/")}`)]));
      crumbs.scrollLeft = crumbs.scrollWidth;
    },
  };
}
