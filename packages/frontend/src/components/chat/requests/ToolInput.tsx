/** What a tool is asked to do, in full: nothing is cut, and fields that have no layout of their own are listed as they are. */
const PATH_KEYS = ['file_path', 'notebook_path', 'path', 'url'];

function Diff({ removed, added }: { removed?: string; added?: string }) {
  const lines = (text: string | undefined, sign: '-' | '+') => text?.split('\n').map((line, index) => (
    <span key={`${sign}${index}`} className={sign === '+' ? 'is-added' : 'is-removed'}>{`${sign} ${line}\n`}</span>
  ));
  return <pre className="chat-request-code raised-surface" tabIndex={0}>{lines(removed, '-')}{lines(added, '+')}</pre>;
}

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

export default function ToolInput({ input }: { input: Record<string, unknown> }) {
  const rest = { ...input };
  const take = (key: string): string | undefined => {
    const value = text(rest[key]);
    if (value !== undefined) delete rest[key];
    return value;
  };
  const description = take('description');
  const paths = PATH_KEYS.map((key) => take(key)).filter((value) => value !== undefined);
  const command = take('command');
  const oldString = take('old_string');
  const newString = take('new_string');
  const content = take('content') ?? take('new_source');
  const edits = Array.isArray(rest.edits) ? rest.edits as Record<string, unknown>[] : null;
  if (edits) delete rest.edits;

  return (
    <div className="chat-request-input">
      {description && <p>{description}</p>}
      {paths.map((path) => <code key={path} className="chat-request-path">{path}</code>)}
      {command !== undefined && <pre className="chat-request-code raised-surface" tabIndex={0}>{command}</pre>}
      {(oldString !== undefined || newString !== undefined) && <Diff removed={oldString} added={newString} />}
      {edits?.map((edit, index) => <Diff key={index} removed={text(edit.old_string)} added={text(edit.new_string)} />)}
      {content !== undefined && <Diff added={content} />}
      {Object.keys(rest).length > 0 && <pre className="chat-request-code raised-surface" tabIndex={0}>{JSON.stringify(rest, null, 2)}</pre>}
    </div>
  );
}
