// The environment `claude` is started with: only what a user's shell gives it to work. Nothing of the hub goes along (its
// UI and webhook tokens, its keys, AZITO_*), nor the marks of a Claude Code session the hub may itself run in
// (CLAUDECODE, CLAUDE_CODE_*), which would change how the new one behaves.

const KEPT = [
  'HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TZ', 'TERM', 'TMPDIR',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'SSH_AUTH_SOCK',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE',
];

const KEPT_WINDOWS = [
  'USERNAME', 'USERPROFILE', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles',
  'ProgramFiles(x86)', 'CommonProgramFiles', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP',
  'COMPUTERNAME', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS',
];

/** The user's own settings for locale and for the Anthropic API (a key, a proxy URL). */
const KEPT_PREFIXES = ['LC_', 'ANTHROPIC_'];

export function buildClaudeEnv(
  platform: NodeJS.Platform,
  source: Record<string, string | undefined>,
  configDir: string | null,
): Record<string, string> {
  // Windows variable names have no case (`Path`, `PATH`).
  const fold = (name: string): string => (platform === 'win32' ? name.toUpperCase() : name);
  const kept = new Set((platform === 'win32' ? [...KEPT, ...KEPT_WINDOWS] : KEPT).map(fold));
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (kept.has(fold(name)) || KEPT_PREFIXES.some((prefix) => fold(name).startsWith(prefix))) env[name] = value;
  }
  if (configDir !== null) env.CLAUDE_CONFIG_DIR = configDir;
  return env;
}

/** What a runner itself is started with, whatever harness it then runs. */
export function buildRunnerEnv(platform: NodeJS.Platform, source: Record<string, string | undefined>): Record<string, string> {
  return buildClaudeEnv(platform, source, null);
}

/**
 * `env` with `host` left out of any proxy. Set even when `env` names no proxy: Claude Code's own settings may name one.
 */
export function withDirectHost(platform: NodeJS.Platform, env: Record<string, string>, host: string): Record<string, string> {
  const isNoProxy = (name: string): boolean => name.toUpperCase() === 'NO_PROXY';
  const hosts = Object.entries(env).filter(([name]) => isNoProxy(name)).flatMap(([, value]) => value.split(',')).filter(Boolean);
  const value = [...new Set([...hosts, host])].join(',');
  const rest = Object.fromEntries(Object.entries(env).filter(([name]) => !isNoProxy(name)));
  // Windows has one variable whatever the case.
  return { ...rest, NO_PROXY: value, ...(platform !== 'win32' && { no_proxy: value }) };
}
