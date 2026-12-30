import { iconElement, isIconName } from "../app/icons.js";
import { matchSettingsResults, normalizedSearchText, type SettingsSearchFieldTarget, type SettingsSearchResult } from "./settingsSearch.js";

export type SettingsShellController = {
  init: () => void;
  prepareOpen: () => void;
  prepareClose: () => void;
  setOpen: (open: boolean) => void;
  handleEscape: () => boolean;
  selectPage: (pageId: string, focus?: boolean) => void;
  revealTarget: (pageId: string, target: HTMLElement) => void;
  refreshEntries: () => void;
  setAdditionalSearchResults: (provider: () => SettingsSearchResult[]) => void;
  setSummary: (pageId: string, summary: string) => void;
  setBadge: (pageId: string, label?: string, tone?: "neutral" | "ready" | "warning" | "danger") => void;
  setSearchTerms: (pageId: string, terms: string[]) => void;
  setScope: (scope: "preferences" | "system") => void;
};

type PageEntry = {
  id: string;
  title: string;
  button: HTMLButtonElement;
  page: HTMLElement;
};
const mobileSettingsQuery = "(max-width: 640px)";

function requiredWithin<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing required settings node: ${selector}`);
  return element;
}

export function createSettingsShell(panel: HTMLElement, onPageVisibilityChange?: (pageId: string | undefined) => void): SettingsShellController {
  const navigation = requiredWithin<HTMLElement>(panel, "#settingsNavigation");
  const content = requiredWithin<HTMLElement>(panel, "#settingsContent");
  const searchInput = requiredWithin<HTMLInputElement>(panel, "#settingsSearchInput");
  const searchEmpty = requiredWithin<HTMLElement>(panel, "#settingsSearchEmpty");
  const searchResults = requiredWithin<HTMLElement>(panel, "#settingsSearchResults");
  const backButton = requiredWithin<HTMLButtonElement>(panel, "#settingsBackButton");
  const mobileTitle = requiredWithin<HTMLElement>(panel, "#settingsMobileTitle");
  const mobile = window.matchMedia(mobileSettingsQuery);
  let entries: PageEntry[] = [];
  let entriesById = new Map<string, PageEntry>();
  let selectedId = "appearance";
  let showingMobileDetail = false;
  let activeScope: "preferences" | "system" = "preferences";
  let open = false;
  let visiblePage: string | undefined;
  let additionalSearchResults: () => SettingsSearchResult[] = () => [];
  let resultSequence = 0;
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;
  let swipe: { pointerId: number; x: number; y: number; distance: number; dragging: boolean } | undefined;
  let hintedSwipeBack = false;

  function entryScope(entry: PageEntry) {
    return entry.button.dataset.settingsScope || entry.button.closest<HTMLElement>("[data-settings-scope]")?.dataset.settingsScope || "preferences";
  }

  function notifyPageVisibility() {
    const next = open && (!mobile.matches || showingMobileDetail) ? selectedId : undefined;
    if (next === visiblePage) return;
    visiblePage = next;
    onPageVisibilityChange?.(next);
  }

  function setOpen(value: boolean) {
    open = value;
    notifyPageVisibility();
  }

  function updateMobilePresentation() {
    const showBack = mobile.matches && showingMobileDetail;
    panel.classList.toggle("settingsShowingDetail", showBack);
    backButton.hidden = !showBack;
    const scopeLabel = activeScope === "system" ? "System" : "Preferences";
    mobileTitle.textContent = showBack ? entriesById.get(selectedId)?.title || scopeLabel : scopeLabel;
    notifyPageVisibility();
  }

  function applySelection(pageId: string, focus = false) {
    const selected = entriesById.get(pageId);
    if (!selected) return;
    selectedId = pageId;
    for (const entry of entries) {
      const active = entry.id === pageId;
      entry.button.classList.toggle("active", active);
      if (active) entry.button.setAttribute("aria-current", "page");
      else entry.button.removeAttribute("aria-current");
      entry.page.hidden = !active;
    }
    showingMobileDetail = mobile.matches;
    updateMobilePresentation();
    if (open && showingMobileDetail && !hintedSwipeBack) {
      hintedSwipeBack = true;
      content.classList.add("settingsBackSwipeHint");
      content.addEventListener("animationend", () => content.classList.remove("settingsBackSwipeHint"), { once: true });
    }
    content.scrollTop = 0;
    if (focus) (mobile.matches ? mobileTitle : selected.page.querySelector<HTMLElement>(".settingsPageTitle"))?.focus({ preventScroll: true });
  }

  function revealTarget(pageId: string, target: HTMLElement) {
    applySelection(pageId);
    for (let parent = target.parentElement; parent && parent !== content; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) parent.open = true;
    }
    requestAnimationFrame(() => {
      if (!target.isConnected) return;
      // scrollIntoView can also scroll overflow-hidden ancestors and clip the header.
      const targetRect = target.getBoundingClientRect();
      content.scrollTop += targetRect.top - content.getBoundingClientRect().top - (content.clientHeight - targetRect.height) / 2;
      const control = target.matches("input, select, textarea, button") ? target
        : Array.from(target.querySelectorAll<HTMLElement>("input, select, textarea")).find(node => !node.closest("[hidden]") && !node.hasAttribute("disabled")) || target.querySelector<HTMLElement>("button");
      if (control && !control.hasAttribute("disabled")) control.focus({ preventScroll: true });
      else {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      panel.querySelectorAll(".settingsSearchHighlight").forEach(node => node.classList.remove("settingsSearchHighlight"));
      target.classList.add("settingsSearchHighlight");
      if (highlightTimer) clearTimeout(highlightTimer);
      highlightTimer = setTimeout(() => target.classList.remove("settingsSearchHighlight"), 1800);
    });
  }

  function showNavigation(focus: boolean) {
    showingMobileDetail = false;
    updateMobilePresentation();
    if (focus) entriesById.get(selectedId)?.button.focus({ preventScroll: true });
  }

  function settingsResults(): SettingsSearchResult[] {
    return entries.filter(entry => entryScope(entry) === "preferences" && entry.button.dataset.settingsAvailable !== "false").flatMap(entry => {
      const rows = Array.from(entry.page.querySelectorAll<SettingsSearchFieldTarget>(".settingsField, .settingsCheckbox, .extSettingsFieldGroup, [data-settings-search-label], .settingsBucketNameRow, .identityFields label, .identityUploadLabel, .settingsActions > button"))
        .filter(row => !row.closest(".settingsAccentPopover") && (!row.closest(".extSettingsFieldGroup") || row.classList.contains("extSettingsFieldGroup")));
      return rows.flatMap(row => {
        const label = row.dataset.settingsSearchLabel || row.querySelector<HTMLElement>(":scope > span:first-child, :scope > .extSettingsGroupLabel")?.textContent?.trim() || row.querySelector("input[aria-label]")?.getAttribute("aria-label") || row.textContent?.trim() || "Setting";
        const section = row.closest<HTMLElement>(".settingsSection");
        const sectionLabel = section?.querySelector("h4")?.textContent?.trim() || entry.title;
        const id = row.dataset.settingsSearchId ||= `setting-${++resultSequence}`;
        const result: SettingsSearchResult = {
          id, kind: "setting", label,
          location: `${entry.title} › ${sectionLabel}`,
          keywords: `${row.dataset.settingsSearchTerms || ""} ${row.querySelector(".settingsHint")?.textContent || ""} ${row.classList.contains("settingsBucketNameRow") ? row.querySelector<HTMLInputElement>("input")?.value || "" : ""}`,
          activate: () => revealTarget(entry.id, row),
        };
        const fields = JSON.parse(row.dataset.settingsSearchFields || "[]") as Array<{ key: string; label: string; keywords: string }>;
        return [result, ...fields.map((field, index) => ({
          ...result, id: `${id}-${index}`, label: field.label, keywords: `${field.keywords} ${label}`,
          activate: () => revealTarget(entry.id, row.resolveSettingsSearchField?.(field.key) || row),
        }))];
      });
    });
  }

  function renderSearchResults(query: string) {
    const focusedId = searchResults.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.settingsResult : undefined;
    searchResults.replaceChildren();
    const results = matchSettingsResults([...settingsResults(), ...additionalSearchResults()], query);
    for (const kind of ["setting", "status"] as const) {
      const groupResults = results.filter(result => result.kind === kind);
      if (!groupResults.length) continue;
      const heading = document.createElement("h3");
      heading.textContent = kind === "setting" ? "Settings" : "System status · Not a setting";
      searchResults.append(heading);
      for (const result of groupResults) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "settingsSearchResult";
        button.dataset.settingsResult = result.id;
        const label = document.createElement("span");
        label.textContent = result.label;
        const location = document.createElement("small");
        location.textContent = result.location;
        button.append(label, location);
        button.addEventListener("click", result.activate);
        searchResults.append(button);
      }
    }
    if (focusedId) searchResults.querySelector<HTMLButtonElement>(`[data-settings-result="${CSS.escape(focusedId)}"]`)?.focus({ preventScroll: true });
    searchEmpty.hidden = results.length > 0;
  }

  function filterNavigation() {
    const query = normalizedSearchText(searchInput.value);
    const searching = Boolean(query) && activeScope === "preferences";
    panel.classList.toggle("settingsSearching", searching);
    searchResults.hidden = !searching;
    let visibleCount = 0;
    for (const entry of entries) {
      const searchText = normalizedSearchText(`${entry.button.dataset.settingsSearch || ""} ${entry.button.dataset.settingsDynamicSearch || ""} ${entry.button.textContent || ""}`);
      const available = entry.button.dataset.settingsAvailable !== "false";
      const visible = available && entryScope(entry) === activeScope && (searching || !query || searchText.includes(query));
      entry.button.hidden = !visible;
      if (visible) visibleCount += 1;
    }
    for (const group of panel.querySelectorAll<HTMLElement>("[data-settings-nav-group]")) {
      group.hidden = !Array.from(group.querySelectorAll<HTMLButtonElement>("[data-settings-page-target]")).some(button => !button.hidden);
    }
    if (searching) renderSearchResults(query);
    else searchEmpty.hidden = visibleCount > 0;
  }

  function refreshEntries() {
    entries = Array.from(navigation.querySelectorAll<HTMLButtonElement>("[data-settings-page-target]")).map(button => {
      const id = button.dataset.settingsPageTarget!;
      const page = requiredWithin<HTMLElement>(panel, `[data-settings-page="${CSS.escape(id)}"]`);
      const title = button.querySelector(".settingsNavTitle")?.textContent?.trim() || button.textContent?.trim() || "Settings";
      return { id, title, button, page };
    });
    entriesById = new Map(entries.map(entry => [entry.id, entry]));
    if (!entriesById.has(selectedId)) selectedId = entries.find(entry => entryScope(entry) === activeScope)?.id || entries[0]?.id || "appearance";
    for (const entry of entries) {
      const active = entry.id === selectedId;
      entry.page.hidden = !active;
      entry.button.classList.toggle("active", active);
      if (active) entry.button.setAttribute("aria-current", "page");
      else entry.button.removeAttribute("aria-current");
    }
    filterNavigation();
    updateMobilePresentation();
  }

  function searchButtons() {
    return activeScope === "preferences" && searchInput.value.trim()
      ? Array.from(searchResults.querySelectorAll<HTMLButtonElement>("button"))
      : entries.filter(entry => !entry.button.hidden).map(entry => entry.button);
  }

  function moveSearchSelection(direction: 1 | -1) {
    const visible = searchButtons();
    if (!visible.length) return;
    const index = visible.indexOf(document.activeElement as HTMLButtonElement);
    visible[index < 0 ? direction === 1 ? 0 : visible.length - 1 : (index + direction + visible.length) % visible.length].focus();
  }

  function init() {
    for (const host of panel.querySelectorAll<HTMLElement>("[data-settings-icon]")) {
      const name = host.dataset.settingsIcon;
      if (name && isIconName(name)) host.replaceChildren(iconElement(name));
    }
    refreshEntries();
    navigation.addEventListener("click", event => {
      const button = (event.target as Element).closest<HTMLButtonElement>("[data-settings-page-target]");
      if (button) applySelection(button.dataset.settingsPageTarget!, true);
    });
    backButton.addEventListener("click", () => showNavigation(true));
    content.addEventListener("pointerdown", event => {
      const target = event.target as Element;
      if (event.pointerType !== "touch" || !event.isPrimary || !mobile.matches || !showingMobileDetail || event.clientX < 28 || target.closest("input, select, textarea, button, a, label, [role=slider]")) return;
      swipe = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, distance: 0, dragging: false };
    });
    content.addEventListener("pointermove", event => {
      if (!swipe || event.pointerId !== swipe.pointerId) return;
      const dx = event.clientX - swipe.x;
      const dy = event.clientY - swipe.y;
      if (!swipe.dragging && Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
        swipe = undefined;
        return;
      }
      if (!swipe.dragging && dx > 14 && dx > Math.abs(dy) * 1.5) {
        swipe.dragging = true;
        content.classList.remove("settingsBackSwipeHint");
        content.classList.add("settingsBackSwiping");
        content.setPointerCapture(event.pointerId);
      }
      if (!swipe.dragging) return;
      swipe.distance = Math.max(0, dx);
      content.style.transform = `translateX(${swipe.distance}px)`;
      event.preventDefault();
    });
    const finishSwipe = (event: PointerEvent) => {
      if (!swipe || event.pointerId !== swipe.pointerId) return;
      const commit = event.type === "pointerup" && swipe.dragging && swipe.distance > Math.min(140, content.clientWidth * .3);
      swipe = undefined;
      content.classList.remove("settingsBackSwiping");
      content.style.transform = "";
      if (content.hasPointerCapture(event.pointerId)) content.releasePointerCapture(event.pointerId);
      if (commit) showNavigation(true);
    };
    content.addEventListener("pointerup", finishSwipe);
    content.addEventListener("pointercancel", finishSwipe);
    searchInput.addEventListener("input", filterNavigation);
    searchInput.addEventListener("keydown", event => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        moveSearchSelection(event.key === "ArrowDown" ? 1 : -1);
      } else if (event.key === "Enter") {
        event.preventDefault();
        searchButtons()[0]?.click();
      }
    });
    navigation.addEventListener("keydown", event => {
      if (event.target === searchInput || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
      event.preventDefault();
      moveSearchSelection(event.key === "ArrowDown" ? 1 : -1);
    });
    mobile.addEventListener("change", () => {
      if (!mobile.matches) showingMobileDetail = false;
      updateMobilePresentation();
    });
    applySelection(selectedId);
    if (mobile.matches) showNavigation(false);
    new MutationObserver(filterNavigation).observe(navigation, { attributes: true, subtree: true, attributeFilter: ["data-settings-available"] });
  }

  function prepareOpen() {
    searchInput.value = "";
    filterNavigation();
    if (mobile.matches) showNavigation(false);
    else applySelection(selectedId);
  }

  function setScope(scope: "preferences" | "system") {
    activeScope = scope;
    const scopeLabel = scope === "system" ? "System" : "Preferences";
    navigation.setAttribute("aria-label", `${scopeLabel} categories`);
    searchInput.setAttribute("aria-label", `Search ${scopeLabel.toLocaleLowerCase()}`);
    backButton.setAttribute("aria-label", `Back to ${scopeLabel.toLocaleLowerCase()} categories`);
    backButton.title = `Back to ${scopeLabel.toLocaleLowerCase()} categories`;
    const closeButton = panel.querySelector<HTMLButtonElement>("#settingsCloseButton");
    closeButton?.setAttribute("aria-label", `Close ${scopeLabel.toLocaleLowerCase()}`);
    if (closeButton) closeButton.title = `Close ${scopeLabel.toLocaleLowerCase()}`;
    searchInput.value = "";
    filterNavigation();
    const first = entries.find(entry => !entry.button.hidden);
    if (first) applySelection(first.id);
  }

  return {
    init,
    prepareOpen,
    prepareClose: () => showNavigation(false),
    setOpen,
    handleEscape: () => {
      if (!mobile.matches || !showingMobileDetail) return false;
      showNavigation(true);
      return true;
    },
    selectPage: applySelection,
    revealTarget,
    refreshEntries,
    setAdditionalSearchResults: provider => {
      additionalSearchResults = provider;
      filterNavigation();
    },
    setSummary: (id, summary) => {
      const node = entriesById.get(id)?.button.querySelector(".settingsNavSummary");
      if (node) node.textContent = summary;
    },
    setBadge: (id, label, tone = "neutral") => {
      const node = entriesById.get(id)?.button.querySelector<HTMLElement>(".settingsNavBadge");
      if (node) {
        node.hidden = !label;
        node.textContent = label || "";
        node.dataset.tone = tone;
      }
    },
    setSearchTerms: (id, terms) => {
      const button = entriesById.get(id)?.button;
      if (button) {
        button.dataset.settingsDynamicSearch = terms.join(" ");
        filterNavigation();
      }
    },
    setScope,
  };
}
