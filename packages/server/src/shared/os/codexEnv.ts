// codex exec には未信頼テキスト（エージェントのペイン出力、Issueタイトル等）がそのまま渡る。
// ハブの全環境変数を継承すると AZITO_UI_TOKEN 等の秘密情報が子プロセスへ漏れるため、
// codex の動作に必要な最小限のキーだけを明示的に許可する（AZITO_* は1つも通さない不変条件）。
//
// この対策で塞げるのは「環境変数経由の秘密漏洩」まで。--sandbox read-only は書き込みを
// 禁じるだけで読み取りは許すため、プロンプトインジェクションで絶対パスを指定されれば
// data.db や ~/.azito/azitoctl.env 等を読み取ることは依然として可能（実測で確認済み）。
// 認証のため HOME / CODEX_HOME を渡さざるを得ず、この env allowlist と cwd 分離では
// 読み取りの遮断は達成できない。読み取り遮断には OS レベルの隔離（専用ユーザー/コンテナ）
// が別途必要（未対応）。
const CODEX_ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TERM',
  // codex --help: --ignore-user-config を付けても auth 情報は CODEX_HOME を見に行く。
  // 落とすと CODEX_HOME を使う構成で認証が失敗する。
  'CODEX_HOME',
  // 環境変数ベースの認証で使われる（非対話実行時の CODEX_API_KEY、
  // 標準的な OPENAI_API_KEY、`codex login --with-api-key` 系の CODEX_ACCESS_TOKEN）
  'CODEX_API_KEY',
  'OPENAI_API_KEY',
  'CODEX_ACCESS_TOKEN',
  // 独自 TLS ルートを使う環境向け
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CODEX_CA_CERTIFICATE',
  // プロキシ経由でしか外部到達できない環境向け（大文字/小文字の両方を尊重する慣習に合わせる）
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'NO_PROXY',
  'no_proxy',
] as const;

export interface CodexEnvOptions {
  /** `CODEX_HOME` to give the process: a string sets it, null removes it, omitted keeps the allowed one from `source`. */
  codexHome?: string | null;
}

/** The minimal environment for a `codex` process: the keys it needs to run and sign in, never any `AZITO_*` or hub secret. */
export function buildCodexEnv(source: NodeJS.ProcessEnv, options: CodexEnvOptions = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of CODEX_ENV_KEYS) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  if (options.codexHome === null) delete env.CODEX_HOME;
  else if (typeof options.codexHome === 'string') env.CODEX_HOME = options.codexHome;
  return env;
}
