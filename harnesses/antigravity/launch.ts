import { nativeChildEnvironment } from '../_shared/nativeEnvironment.js';
import { findNativeExecutable } from '../_shared/nativeExecutable.js';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { resolve, isAbsolute, join, dirname, parse, relative } from 'node:path';
import {
  lstatSync,
  mkdirSync,
  realpathSync,
  openSync,
  closeSync,
  readSync,
  writeFileSync,
  fstatSync,
  constants,
} from 'node:fs';
export interface AntigravityOptions {
  id?: string;
  /** Trusted host instructions, not command-line or prompt text. */
  guidance?: string;
  command?: string;
  args?: string[];
  geminiDir?: string;
  appDataDir?: string;
  cliDirName?: string;
  profileMode?: 'managed' | 'existing';
  /** Trusted existing private external directory; mandatory for existing mode. */
  logDir?: string;
  startupTimeoutMs?: number;
  requestTimeoutMs?: number;
  promptTimeoutMs?: number;
  interactionTimeoutMs?: number;
  questionTimeoutMs?: number;
}
const markerName = '.pi-web-antigravity-owner';
const marker = 'pi-web-antigravity-profile-v1\n';
const segment = (v: string): string => {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(v))
    throw new Error('Antigravity profile directories require safe single segments');
  return v;
};
function existing(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}
function privateDirectory(path: string): void {
  const st = lstatSync(path);
  if (
    !st.isDirectory() ||
    st.isSymbolicLink() ||
    process.getuid === undefined ||
    st.uid !== process.getuid() ||
    (st.mode & 0o777) !== 0o700
  )
    throw new Error('Antigravity profile requires an owned private directory; permissions were not changed');
}
function existingNativeDirectory(path: string): void {
  const st = lstatSync(path);
  // Native-created0755 descendants remain protected by their private0700 root.
  // Never chmod them: forbid foreign ownership and group/other write instead.
  if (
    !st.isDirectory() ||
    st.isSymbolicLink() ||
    process.getuid === undefined ||
    st.uid !== process.getuid() ||
    (st.mode & 0o022) !== 0
  )
    throw new Error('Antigravity existing profile directory must be owned and not group/other writable');
}
function noSymlinks(path: string): void {
  let current = parse(path).root;
  for (const component of path.slice(current.length).split(/[\\/]/).filter(Boolean)) {
    current = join(current, component);
    if (existing(current)?.isSymbolicLink()) throw new Error('Antigravity profile symlink rejected');
  }
}
export function captureLaunch(options: AntigravityOptions) {
  const command = options.command ?? 'agy';
  const args = [...(options.args ?? ['acp'])];
  if (
    args.some(
      (a) =>
        a === '--' ||
        /^--(?:no-)?(?:gemini[-_]dir|app[-_]data[-_]dir|cli[-_]dir[-_]name|include[-_]default[-_]customizations|disable[-_]telemetry|(?:cli[-_])?log[-_]file|telemetry|customizations)(?:=|$)/.test(
          a,
        ),
    )
  )
    throw new Error('Antigravity managed launch flags cannot be overridden');
  const mode = options.profileMode ?? 'managed';
  if (mode !== 'managed' && mode !== 'existing')
    throw new Error('Antigravity profileMode must be managed or existing');
  if (
    mode === 'existing' &&
    (options.geminiDir === undefined ||
      options.appDataDir === undefined ||
      options.cliDirName === undefined ||
      options.logDir === undefined)
  )
    throw new Error(
      'Antigravity existing profile requires explicit geminiDir, appDataDir, cliDirName and external logDir',
    );
  const home = homedir();
  const root = options.geminiDir ?? join(home, '.pi-web-antigravity');
  if (!isAbsolute(root) || resolve(root) !== root)
    throw new Error('Antigravity Gemini root must be canonical absolute');
  const fromRootToHome = relative(root, home);
  if (
    root === parse(root).root ||
    !fromRootToHome ||
    (!fromRootToHome.startsWith('..') && !isAbsolute(fromRootToHome))
  )
    throw new Error('Antigravity profile cannot be home, filesystem root or a home ancestor');
  const app = segment(options.appDataDir ?? 'pi-web');
  const cli = segment(options.cliDirName ?? 'cli');
  const externalLog = options.logDir;
  if (externalLog !== undefined && (!isAbsolute(externalLog) || resolve(externalLog) !== externalLog))
    throw new Error('Antigravity logDir must be canonical absolute');
  if (externalLog !== undefined) {
    const fromProfile = relative(root, externalLog);
    const toProfile = relative(externalLog, root);
    if (
      !fromProfile ||
      (!fromProfile.startsWith('..') && !isAbsolute(fromProfile)) ||
      (!toProfile.startsWith('..') && !isAbsolute(toProfile))
    )
      throw new Error('Antigravity external logDir must be outside profile with no ancestor overlap');
  }
  const env = nativeChildEnvironment(process.env);
  return {
    available: Boolean(findNativeExecutable(command, env)),
    appRoot: join(root, app),
    prepare(cwd: string) {
      if (!isAbsolute(cwd) || realpathSync(cwd) !== cwd || !lstatSync(cwd).isDirectory())
        throw new Error('Antigravity workspace must be canonical absolute directory');
      noSymlinks(root);
      if (realpathSync(dirname(root)) !== dirname(root))
        throw new Error('Antigravity profile parent must exist and be canonical');
      const directories = [join(root, app), join(root, app, cli)];
      // Validate external logging before any provisioning. No source-profile
      // files are opened in existing mode, including the managed marker.
      if (externalLog !== undefined) {
        noSymlinks(externalLog);
        privateDirectory(externalLog);
        if (realpathSync(externalLog) !== externalLog)
          throw new Error('Antigravity logDir confinement failed');
        const profile = existing(root);
        if (profile) {
          const log = lstatSync(externalLog);
          for (let parent = externalLog; ; parent = dirname(parent)) {
            const st = lstatSync(parent);
            if (st.dev === profile.dev && st.ino === profile.ino)
              throw new Error('Antigravity logDir aliases a profile descendant');
            if (parent === dirname(parent)) break;
          }
          for (let parent = root; ; parent = dirname(parent)) {
            const st = lstatSync(parent);
            if (st.dev === log.dev && st.ino === log.ino)
              throw new Error('Antigravity logDir aliases a profile ancestor');
            if (parent === dirname(parent)) break;
          }
        }
      }
      const claim = join(root, markerName);
      if (mode === 'existing') {
        privateDirectory(root);
        for (const directory of directories) {
          noSymlinks(directory);
          existingNativeDirectory(directory);
        }
      } else if (!existing(root)) {
        mkdirSync(root, { mode: 0o700 });
        privateDirectory(root);
        const fd = openSync(claim, 'wx', 0o600);
        try {
          writeFileSync(fd, marker);
        } finally {
          closeSync(fd);
        }
      } else {
        privateDirectory(root);
        const st = existing(claim);
        if (
          !st ||
          !st.isFile() ||
          st.isSymbolicLink() ||
          st.uid !== process.getuid?.() ||
          (st.mode & 0o777) !== 0o600 ||
          st.size !== Buffer.byteLength(marker)
        )
          throw new Error('Antigravity profile root is not claimed by this adapter');
        const fd = openSync(claim, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const opened = fstatSync(fd);
          if (
            !opened.isFile() ||
            opened.uid !== st.uid ||
            opened.ino !== st.ino ||
            opened.dev !== st.dev ||
            opened.size !== Buffer.byteLength(marker) ||
            (opened.mode & 0o777) !== 0o600
          )
            throw new Error('Antigravity ownership marker changed');
          const bytes = Buffer.alloc(Buffer.byteLength(marker) + 1);
          const count = readSync(fd, bytes, 0, bytes.length, 0);
          if (count !== Buffer.byteLength(marker) || bytes.subarray(0, count).toString('utf8') !== marker)
            throw new Error('Invalid Antigravity profile ownership marker');
        } finally {
          closeSync(fd);
        }
      }
      if (realpathSync(root) !== root) throw new Error('Antigravity profile confinement failed');
      if (mode === 'managed') {
        // Preflight every existing descendant before creating anything beneath it.
        for (const directory of directories) if (existing(directory)) privateDirectory(directory);
        for (const directory of directories)
          if (!existing(directory)) {
            mkdirSync(directory, { mode: 0o700 });
            privateDirectory(directory);
          }
      }
      const log = join(externalLog ?? directories[1]!, `native-${randomUUID()}.log`);
      const fd = openSync(log, 'wx', 0o600);
      closeSync(fd);
      return {
        command,
        args: [
          ...args,
          `--gemini-dir=${root}`,
          `--app-data-dir=${app}`,
          `--cli_dir_name=${cli}`,
          '--include-default-customizations=false',
          '--disable-telemetry=true',
          `--log-file=${log}`,
        ],
        cwd,
        env,
      };
    },
  };
}
