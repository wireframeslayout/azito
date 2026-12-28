import { randomUUID } from 'node:crypto';
import { buildCommandSpec } from '../../../shared/exec/commandSpec';
import {
  INPUT_CATALOG_DROP_ENV,
  INPUT_CATALOG_MAX_OUTPUT_BYTES,
  INPUT_CATALOG_TIMEOUT_MS,
  InputCatalogError,
  codexSkillEntrySchema,
  codexSkillsListResultSchema,
  inputCatalogError,
  isRecord,
  normalizeInputCandidates,
  type CodexSkillsListResult,
  type IInputCatalog,
  type InputCandidate,
  type InputCatalogDeps,
  type InputCatalogTarget,
  type RawInputCandidate,
} from '../InputCatalog';

function codexSkillsRequestId(): string {
  return `azito-skills-${randomUUID()}`;
}

function codexRequestLines(requestId: string, cwd: string): string {
  const lines = [
    { id: 1, method: 'initialize', params: { clientInfo: { name: 'azito', version: '0.1.0' } } },
    { method: 'initialized' },
    { id: requestId, method: 'skills/list', params: { cwds: [cwd] } },
  ];
  return `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`;
}

export function parseCodexCatalogOutput(stdout: string, requestId: string): CodexSkillsListResult {
  let result: CodexSkillsListResult | null = null;
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (line === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new InputCatalogError('invalid_response', 'The codex response was not JSON');
    }
    if (!isRecord(value)) throw new InputCatalogError('invalid_response', 'The codex response was not an object');
    if (value.id !== requestId) continue;
    if (value.error !== undefined) throw new InputCatalogError('invalid_response', 'The codex skills/list request failed');
    const parsed = codexSkillsListResultSchema.safeParse(value.result);
    if (!parsed.success) throw new InputCatalogError('invalid_response', 'The codex skills/list response was not the expected shape');
    result = parsed.data;
  }
  if (result === null) throw new InputCatalogError('invalid_response', 'The codex response had no skills/list result');
  return result;
}

export function codexCandidatesFromOutput(stdout: string, requestId: string): InputCandidate[] {
  const result = parseCodexCatalogOutput(stdout, requestId);
  const raws: RawInputCandidate[] = [];
  for (const entry of result.data) {
    for (const item of entry.skills) {
      const parsed = codexSkillEntrySchema.safeParse(item);
      if (!parsed.success || parsed.data.enabled === false) continue;
      raws.push({ trigger: '$', kind: 'skill', name: parsed.data.name, description: parsed.data.description });
    }
  }
  return normalizeInputCandidates(raws);
}

export class CodexInputCatalog implements IInputCatalog {
  /** Codex has no built-in `/` list: the definitions' `/` commands are added beside its skills. */
  readonly appendsFileCommands = true;

  constructor(private readonly deps: InputCatalogDeps) {}

  async list(target: InputCatalogTarget): Promise<InputCandidate[]> {
    const requestId = codexSkillsRequestId();
    const spec = buildCommandSpec('codex', ['app-server'], {
      cwd: target.cwd,
      dropEnv: [...INPUT_CATALOG_DROP_ENV],
      stdin: codexRequestLines(requestId, target.cwd),
      closeStdinWhen: { stdoutIncludes: requestId },
      timeoutMs: INPUT_CATALOG_TIMEOUT_MS,
      maxOutputBytes: INPUT_CATALOG_MAX_OUTPUT_BYTES,
    });
    let result;
    try {
      result = await this.deps.transportFactory.getTransport(target.server).run(spec);
    } catch (err) {
      throw inputCatalogError(err, 'codex');
    }
    if (result.exitCode !== 0) throw new InputCatalogError('exit_code', `codex ended with exit code ${result.exitCode}`);
    return codexCandidatesFromOutput(result.stdout, requestId);
  }
}
