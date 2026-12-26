// What looks like a secret in a proposal. A known key format is certain and refused; anything else that only looks like one
// is shown to a person with its place (never its value), who decides. Not `redactSecretText`: that guard hides generously
// in logs, which refusing a page cannot afford.
import type { SecretFinding } from './wikiTypes';

type Rule = [type: string, pattern: RegExp];

const CERTAIN: Rule[] = [
  ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['github_token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/],
  ['slack_token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['aws_access_key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['google_api_key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['api_key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]*[0-9][A-Za-z0-9_-]{19,}/],
  ['azito_token', /\bazt\.(?:task|client|session)\.\d+\.[0-9a-f]{64}/],
];

const NAMES = '(?:password|passwd|passphrase|secret|token|api[_ -]?key|private[_ -]?key|access[_ -]?key|(?<=_)key|パスワード|合言葉|トークン|秘密鍵|暗証番号)';
/** `name = value`, `name: value`, `name is value`, `パスワードは value`. The value is ASCII: Japanese after the name is prose. */
const ASSIGNMENT = new RegExp(`${NAMES}["'\`]?[ \\t]*(?<separator>[=:]|は|\\bis\\b)[ \\t]*["'\`]?(?<value>[\\x21-\\x7e]+)`, 'giu');
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:([^\s/@]+)@/gi;
const BEARER = /\bBearer[ \t]+([A-Za-z0-9._~+/=-]{8,})/g;
const HEX = /\b[0-9a-fA-F]{32,}\b/g;
const MIXED_RUN = /(?<![A-Za-z0-9_/.-])[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_/.-])/g;
/** What may stand before a 40 digit hex number that is a git commit id. */
const COMMIT_CONTEXT = /(?:commit|コミット|sha-?1?|revision|rev|\/commit\/|@)[ \t:#"'`(（]*$/i;

const PLACEHOLDER = /^(?:<.*|[-=?+]?\$.*|your[-_].*|%.*%|\*+|x{3,}|\.{3}.*|…|\{.*|\[.*)$|^(?:string|number|boolean|null|undefined|true|false|none|required|optional)[,;)|]*$/i;

/** A value worth asking about: long enough, and more than a word. */
function isSecretValue(value: string): boolean {
  const bare = value.replace(/["'`,;.)\]]+$/, '');
  return bare.length >= 4 && !PLACEHOLDER.test(bare) && (/[0-9!@#$%^&*+=]/.test(bare) || bare.length >= 12);
}

function valueMatches(line: string, pattern: RegExp): boolean {
  return [...line.matchAll(pattern)].some((m) => isSecretValue(m.groups?.value ?? m[1]));
}

/** After a word of prose (`は`, `is`) a long word is just the next word: a value there needs a digit or a symbol. */
function hasAssignment(line: string): boolean {
  return [...line.matchAll(ASSIGNMENT)].some((m) => {
    const { separator, value } = m.groups!;
    return isSecretValue(value) && (/^[=:]$/.test(separator) || /[0-9!@#$%^&+=]/.test(value));
  });
}

function hasTokenRun(line: string): boolean {
  const hex = [...line.matchAll(HEX)].some((m) => !(m[0].length === 40 && COMMIT_CONTEXT.test(line.slice(0, m.index))));
  return hex || [...line.matchAll(MIXED_RUN)].some((m) => /[a-z]/.test(m[0]) && /[A-Z]/.test(m[0]) && /[0-9]/.test(m[0]));
}

function scanLine(line: string): Array<Pick<SecretFinding, 'type' | 'certainty'>> {
  const certain = CERTAIN.filter(([, pattern]) => pattern.test(line)).map(([type]) => ({ type, certainty: 'certain' as const }));
  if (certain.length > 0) return certain;
  const possible: string[] = [];
  if (hasAssignment(line)) possible.push('password_or_token');
  if (valueMatches(line, URL_CREDENTIALS)) possible.push('url_credentials');
  if (valueMatches(line, BEARER)) possible.push('bearer_token');
  if (possible.length === 0 && hasTokenRun(line)) possible.push('long_random_string');
  return possible.map((type) => ({ type, certainty: 'possible' as const }));
}

export function findSecrets(fields: Array<{ field: string; text: string }>): SecretFinding[] {
  return fields.flatMap(({ field, text }) => text.normalize('NFKC').split('\n')
    .flatMap((line, index) => scanLine(line).map((found) => ({ field, line: index + 1, ...found }))));
}
