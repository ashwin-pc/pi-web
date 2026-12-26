import { AsyncLocalStorage } from "node:async_hooks";
import {
  DefaultResourceLoader,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";

type LoaderOptions = ConstructorParameters<typeof DefaultResourceLoader>[0];
type LoaderFactory = (options: LoaderOptions) => ResourceLoader;

export type ExtensionLoadError = {
  path: string;
  error: string;
};

export type ExtensionLoadStatus = {
  state: "loading" | "ready" | "degraded";
  cwd: string;
  attempt: number;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  timeoutMs: number;
  fetchTimeoutMs: number;
  extensionCount: number;
  /** Present in session status responses; omitted by older servers. Paths only. */
  loadedExtensions?: Array<{ path: string }>;
  errors: ExtensionLoadError[];
  message: string;
  /**
   * True when a prior extension load exceeded `loadTimeoutMs` and we fell back
   * to the extension-free loader without being able to stop the primary load.
   * Extension entry files run in-process on the main thread, so the aborted
   * module code may still be executing (timers, sockets, child processes).
   * The status cannot claim containment that did not happen.
   */
  loadStillRunning?: boolean;
};

export type ResilientResourceLoaderOptions = {
  loaderOptions: LoaderOptions;
  resolveAdditionalExtensionPaths?: (projectTrusted?: boolean) => string[];
  resolveProjectTrust?: () => boolean | Promise<boolean>;
  loadTimeoutMs?: number;
  fetchTimeoutMs?: number;
  createLoader?: LoaderFactory;
  log?: Pick<Console, "info" | "warn" | "error">;
};

type ExtensionFetchContext = {
  timeoutMs: number;
  log: Pick<Console, "warn">;
};

const extensionFetchContext = new AsyncLocalStorage<ExtensionFetchContext>();
const nativeFetch = globalThis.fetch.bind(globalThis);
const fetchWrapperKey = Symbol.for("pi-web.extension-fetch-wrapper");

function displayFetchTarget(input: string | URL | Request): string {
  try {
    const raw = input instanceof Request ? input.url : String(input);
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch {
    return "<invalid URL>";
  }
}

function installExtensionFetchTimeout() {
  const markedGlobal = globalThis as typeof globalThis & Record<symbol, boolean | undefined>;
  if (markedGlobal[fetchWrapperKey]) return;
  markedGlobal[fetchWrapperKey] = true;
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const context = extensionFetchContext.getStore();
    if (!context || context.timeoutMs <= 0) return nativeFetch(input, init);

    const controller = new AbortController();
    const inputSignal = init?.signal || (input instanceof Request ? input.signal : undefined);
    const relayAbort = () => controller.abort(inputSignal?.reason);
    if (inputSignal?.aborted) relayAbort();
    else inputSignal?.addEventListener("abort", relayAbort, { once: true });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Extension fetch timed out after ${context.timeoutMs}ms`));
    }, context.timeoutMs);
    timer.unref?.();

    try {
      return await nativeFetch(input, { ...init, signal: controller.signal });
    } catch (error) {
      if (!timedOut) throw error;
      const target = displayFetchTarget(input);
      const message = `Extension fetch timed out after ${context.timeoutMs}ms: ${target}`;
      context.log.warn(`[extensions] ${message}`);
      throw new Error(message, { cause: error });
    } finally {
      clearTimeout(timer);
      inputSignal?.removeEventListener("abort", relayAbort);
    }
  };
}

installExtensionFetchTimeout();

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function positiveMs(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && Number(value) > 0 ? Number(value) : fallback;
}

/**
 * Race `promise` against `timeoutMs`. On timeout the returned promise rejects
 * and, if a `controller` is supplied, it is aborted so cooperative loaders can
 * stop. The inner `promise` is NOT awaited after a timeout: whether it later
 * resolves or rejects is reported through `onSettled` (useful for logging that
 * an orphan load eventually finished) rather than surfaced to the caller.
 *
 * Note: `AbortSignal` alone cannot interrupt synchronous CPU work on the main
 * thread. Full isolation (worker_thread / child process) is the only reliable
 * stop; this helper provides the cooperative half of that story.
 */
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  controller?: AbortController,
  onSettled?: (result: { ok: true; value: T } | { ok: false; error: unknown }) => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  // Always observe the inner promise so Node never sees an unhandled rejection
  // and so callers can learn when an orphaned load eventually completed.
  if (onSettled) {
    promise.then(
      (value) => onSettled({ ok: true, value }),
      (error) => onSettled({ ok: false, error }),
    );
  } else {
    promise.catch(() => undefined);
  }
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          try { controller?.abort(new Error(message)); } catch { /* ignore */ }
          reject(new Error(message));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (!timedOut) {
      // No-op: the promise settled on its own, nothing to abort.
    }
  }
}

export class ResilientResourceLoader implements ResourceLoader {
  private active: ResourceLoader;
  /** Whether `active` is a successfully loaded primary loader (rather than the extension-free fallback). */
  private activeIsPrimary = false;
  private readonly createLoader: LoaderFactory;
  private readonly log: Pick<Console, "info" | "warn" | "error">;
  private readonly loadTimeoutMs: number;
  private readonly fetchTimeoutMs: number;
  private readonly primaryOptions: LoaderOptions;
  private readonly resolveAdditionalExtensionPaths?: (projectTrusted?: boolean) => string[];
  private readonly resolveProjectTrust?: () => boolean | Promise<boolean>;
  private readonly fallbackOptions: LoaderOptions;
  private activePrimaryPathsKey = "";
  /** Whether the last completed load applied project extensions; the extension-free fallback records false. */
  private appliedProjectTrust?: boolean;
  private readonly extendedResources: Array<Parameters<ResourceLoader["extendResources"]>[0]> = [];
  private attempt = 0;
  private reloadPromise?: Promise<void>;
  private status: ExtensionLoadStatus;

  constructor(options: ResilientResourceLoaderOptions) {
    this.createLoader = options.createLoader || ((loaderOptions) => new DefaultResourceLoader(loaderOptions));
    this.log = options.log || console;
    this.loadTimeoutMs = positiveMs(options.loadTimeoutMs, 8_000);
    this.fetchTimeoutMs = positiveMs(options.fetchTimeoutMs, 3_000);
    this.primaryOptions = options.loaderOptions;
    this.resolveAdditionalExtensionPaths = options.resolveAdditionalExtensionPaths;
    this.resolveProjectTrust = options.resolveProjectTrust;
    this.fallbackOptions = {
      ...options.loaderOptions,
      additionalExtensionPaths: [],
      extensionFactories: [],
      noExtensions: true,
    };
    this.active = this.createLoader(this.fallbackOptions);
    this.status = {
      state: "loading",
      cwd: options.loaderOptions.cwd,
      attempt: 0,
      timeoutMs: this.loadTimeoutMs,
      fetchTimeoutMs: this.fetchTimeoutMs,
      extensionCount: 0,
      errors: [],
      message: "Extensions have not loaded yet.",
    };
  }

  getStatus(): ExtensionLoadStatus {
    return {
      ...this.status,
      errors: this.status.errors.map((error) => ({ ...error })),
    };
  }

  getAppliedProjectTrust(): boolean | undefined {
    return this.appliedProjectTrust;
  }

  getExtensions() {
    return this.active.getExtensions();
  }

  getSkills() {
    return this.active.getSkills();
  }

  getPrompts() {
    return this.active.getPrompts();
  }

  getThemes() {
    return this.active.getThemes();
  }

  getAgentsFiles() {
    return this.active.getAgentsFiles();
  }

  getSystemPrompt() {
    return this.active.getSystemPrompt();
  }

  getSystemPromptSource() {
    return this.active.getSystemPromptSource();
  }

  getAppendSystemPrompt() {
    return this.active.getAppendSystemPrompt();
  }

  getAppendSystemPromptSources() {
    return this.active.getAppendSystemPromptSources();
  }

  extendResources(paths: Parameters<ResourceLoader["extendResources"]>[0]) {
    this.extendedResources.push(paths);
    this.active.extendResources(paths);
  }

  reload(options?: Parameters<ResourceLoader["reload"]>[0]): Promise<void> {
    if (this.reloadPromise) return this.reloadPromise;
    this.reloadPromise = this.performReload(options).finally(() => {
      this.reloadPromise = undefined;
    });
    return this.reloadPromise;
  }

  private async performReload(options?: Parameters<ResourceLoader["reload"]>[0]): Promise<void> {
    const attempt = ++this.attempt;
    const started = Date.now();
    this.status = {
      state: "loading",
      cwd: this.primaryOptions.cwd,
      attempt,
      startedAt: new Date(started).toISOString(),
      timeoutMs: this.loadTimeoutMs,
      fetchTimeoutMs: this.fetchTimeoutMs,
      extensionCount: this.active.getExtensions().extensions.length,
      errors: [],
      message: attempt === 1 ? "Loading extensions…" : "Retrying extensions…",
    };
    this.log.info(`[extensions] load started cwd=${this.primaryOptions.cwd} attempt=${attempt} timeoutMs=${this.loadTimeoutMs} fetchTimeoutMs=${this.fetchTimeoutMs}`);

    await this.primaryOptions.settingsManager?.reload();
    const projectTrusted = this.resolveProjectTrust
      ? await this.resolveProjectTrust()
      : undefined;
    const additionalExtensionPaths = this.resolveAdditionalExtensionPaths?.(projectTrusted)
      ?? this.primaryOptions.additionalExtensionPaths
      ?? [];
    const primaryOptions = { ...this.primaryOptions, additionalExtensionPaths };
    const primaryPathsKey = JSON.stringify(additionalExtensionPaths);

    // Reuse the successful primary loader on reload. DefaultResourceLoader only
    // clears pi's process-global extension factory cache after that same loader
    // has loaded once; replacing it with a fresh instance here made every
    // pi-web /reload silently reuse stale extension source. A trust-list change
    // deliberately creates a new loader so newly allowed or revoked paths take
    // effect on this reload.
    const reusePrimary = this.activeIsPrimary && this.activePrimaryPathsKey === primaryPathsKey;
    const candidate = reusePrimary ? this.active : this.createLoader(primaryOptions);
    if (!reusePrimary) {
      for (const paths of this.extendedResources) candidate.extendResources(paths);
    }
    // Composite AbortSignal: timeout aborts via `loadController`; any upstream
    // signal in `options.signal` is relayed so callers can cancel too. This is
    // cooperative — loaders that honour `signal` will stop, but a synchronously
    // blocking entry file cannot be interrupted this way (requires isolation).
    const loadController = new AbortController();
    const upstreamSignal = (options as { signal?: AbortSignal } | undefined)?.signal;
    const relayUpstreamAbort = () => {
      try { loadController.abort(upstreamSignal?.reason); } catch { /* ignore */ }
    };
    if (upstreamSignal) {
      if (upstreamSignal.aborted) relayUpstreamAbort();
      else upstreamSignal.addEventListener("abort", relayUpstreamAbort, { once: true });
    }
    const reloadOptions = {
      ...(options as Record<string, unknown> | undefined),
      signal: loadController.signal,
    } as Parameters<ResourceLoader["reload"]>[0];
    let loadStillRunning = false;
    const cwdForLog = this.primaryOptions.cwd;
    const log = this.log;
    try {
      const reloadOptions = projectTrusted !== undefined
        ? { ...options, resolveProjectTrust: async () => projectTrusted }
        : options;
      await withTimeout(
        extensionFetchContext.run(
          { timeoutMs: this.fetchTimeoutMs, log: this.log },
          () => candidate.reload(reloadOptions),
        ),
        this.loadTimeoutMs,
        `Extension loading timed out after ${this.loadTimeoutMs}ms`,
        loadController,
        (result) => {
          if (!loadStillRunning) return;
          if (result.ok) {
            log.warn(`[extensions] timed-out load eventually completed cwd=${cwdForLog} attempt=${attempt} (result discarded)`);
          } else {
            log.warn(`[extensions] timed-out load eventually rejected cwd=${cwdForLog} attempt=${attempt}: ${errorMessage(result.error)}`);
          }
        },
      );
      const result = candidate.getExtensions();
      this.active = candidate;
      this.activeIsPrimary = true;
      this.activePrimaryPathsKey = primaryPathsKey;
      const durationMs = Date.now() - started;
      this.status = {
        state: result.errors.length > 0 ? "degraded" : "ready",
        cwd: this.primaryOptions.cwd,
        attempt,
        startedAt: new Date(started).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs,
        timeoutMs: this.loadTimeoutMs,
        fetchTimeoutMs: this.fetchTimeoutMs,
        extensionCount: result.extensions.length,
        errors: result.errors,
        message: result.errors.length > 0
          ? `Loaded ${result.extensions.length} extensions with ${result.errors.length} error${result.errors.length === 1 ? "" : "s"}.`
          : `Loaded ${result.extensions.length} extension${result.extensions.length === 1 ? "" : "s"}.`,
      };
      if (projectTrusted !== undefined) {
        this.appliedProjectTrust = projectTrusted;
      }
      this.log.info(`[extensions] load ${this.status.state} cwd=${this.primaryOptions.cwd} attempt=${attempt} durationMs=${durationMs} extensions=${result.extensions.length} errors=${result.errors.length}`);
      for (const error of result.errors) this.log.error(`[extensions] failed path=${error.path}: ${error.error}`);
      return;
    } catch (error) {
      const loadError = errorMessage(error);
      // A timeout error aborted `loadController`; distinguish it from a plain
      // loader rejection (which came back before the timer fired) so the status
      // can report honestly whether an orphan load may still be running.
      loadStillRunning = loadController.signal.aborted && !upstreamSignal?.aborted
        && loadError === `Extension loading timed out after ${this.loadTimeoutMs}ms`;
      this.log.error(`[extensions] load failed cwd=${this.primaryOptions.cwd} attempt=${attempt}: ${loadError}`);
      // When the primary load has timed out we cannot stop extension code that
      // is already running on the main thread. Drop our reference to the
      // timed-out loader (its orphan reload promise is observed by withTimeout
      // so it will not surface as an unhandled rejection) and install an
      // extension-free fallback for new work — but do NOT claim the extension
      // code was "disabled" when it may still be executing in-process.
      const fallback = this.createLoader(this.fallbackOptions);
      for (const paths of this.extendedResources) fallback.extendResources(paths);
      try {
        const fallbackOptions = projectTrusted !== undefined
          ? { ...options, resolveProjectTrust: async () => projectTrusted }
          : options;
        await fallback.reload(fallbackOptions);
        this.active = fallback;
        this.activeIsPrimary = false;
        this.appliedProjectTrust = false;
      } catch (fallbackError) {
        this.log.error(`[extensions] extension-free fallback failed cwd=${this.primaryOptions.cwd}: ${errorMessage(fallbackError)}`);
        throw fallbackError;
      }
      const durationMs = Date.now() - started;
      this.status = {
        state: "degraded",
        cwd: this.primaryOptions.cwd,
        attempt,
        startedAt: new Date(started).toISOString(),
        completedAt: new Date().toISOString(),
        durationMs,
        timeoutMs: this.loadTimeoutMs,
        fetchTimeoutMs: this.fetchTimeoutMs,
        extensionCount: 0,
        errors: [{ path: "<extension loader>", error: loadError }],
        message: loadStillRunning
          ? "Extension load timed out and could not be cancelled; the extension-free fallback is active, but the previous extension load may still be running in-process."
          : "Extensions were disabled after loading failed. Core pi-web is still available.",
        ...(loadStillRunning ? { loadStillRunning: true } : {}),
      };
      if (loadStillRunning) {
        this.log.warn(`[extensions] continuing without extensions cwd=${this.primaryOptions.cwd} attempt=${attempt} durationMs=${durationMs} note=timed-out-load-may-still-be-running`);
      } else {
        this.log.warn(`[extensions] continuing without extensions cwd=${this.primaryOptions.cwd} attempt=${attempt} durationMs=${durationMs}`);
      }
    } finally {
      if (upstreamSignal) upstreamSignal.removeEventListener("abort", relayUpstreamAbort);
    }
  }
}
