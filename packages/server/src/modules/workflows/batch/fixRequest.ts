import { dataBlock } from '../steps/runtime/stepPrompt';

const MAX_FILES = 50;
const MAX_FILE_CHARS = 4000;
const FROM_BRANCH = 'comes from the sub-thread and its branch';

/** The names as JSON strings, as many as fit, and how many were left out. */
function fileLines(files: readonly string[]): string[] {
  const lines: string[] = [];
  let chars = 0;
  for (const file of files.slice(0, MAX_FILES)) {
    const line = JSON.stringify(file);
    if (chars + line.length > MAX_FILE_CHARS) break;
    lines.push(line);
    chars += line.length;
  }
  return lines.length === files.length ? lines : [...lines, `(${files.length - lines.length} more)`];
}

/** What the run that resolves a conflict is asked to do. */
export function fixRequest({ into, files, request, blocking }: {
  into: string; files: readonly string[]; request: string;
  /** Untracked files that lie where the merge writes. */
  blocking: readonly string[];
}): string {
  return [
    `統合の枝のコミット ${into} を、この作業フォルダーの枝に取り込み、ぶつかりを直してコミットしてください。`,
    'この枝がもともと頼まれた内容（下）と、統合の枝の側の変更の、両方を生かしてください。',
    dataBlock('What this branch was asked to do', [request], FROM_BRANCH),
    dataBlock('Files that conflicted', fileLines(files), FROM_BRANCH),
    ...(blocking.length === 0 ? [] : [
      '次の追跡していないファイルが、取り込みで書く場所にあります。消さずに作業フォルダーの外へ移してから、取り込んでください（コミットに入れない）。',
      dataBlock('Untracked files in the way', fileLines(blocking), FROM_BRANCH),
    ]),
  ].join('\n\n');
}
