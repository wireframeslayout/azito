import type { ReactNode } from 'react';
import { VisibleText } from '../../ui';

/**
 * What a tool is asked to do, in full: what is allowed is what is shown here. The few tools whose form is known have their main
 * parts laid out, and every other field follows under its own name. Any other tool, or form, is shown as its whole input.
 */
type Input = Record<string, unknown>;

/** The fields laid out by themselves, per tool; each only while it holds a string. */
const LAID_OUT: Record<string, readonly string[]> = {
  Bash: ['description', 'command'],
  Edit: ['file_path', 'old_string', 'new_string'],
  MultiEdit: ['file_path'],
  Write: ['file_path', 'content'],
  NotebookEdit: ['notebook_path', 'new_source'],
};

const isObject = (value: unknown): value is Input => typeof value === 'object' && value !== null && !Array.isArray(value);

function Code({ children }: { children: ReactNode }) {
  return <pre className="chat-request-code" tabIndex={0}>{children}</pre>;
}

const whole = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));

function Named({ name, value }: { name: string; value: unknown }) {
  return (
    <div className="chat-request-field">
      <span className="chat-request-name"><VisibleText text={name} oneLine /></span>
      <Code><VisibleText text={whole(value)} /></Code>
    </div>
  );
}

function Diff({ removed, added }: { removed?: string; added?: string }) {
  const lines = (text: string | undefined, sign: '-' | '+') => text?.split('\n').map((line, index) => (
    <span key={`${sign}${index}`} className={sign === '+' ? 'is-added' : 'is-removed'}>{`${sign} `}<VisibleText text={line} />{'\n'}</span>
  ));
  return <Code>{lines(removed, '-')}{lines(added, '+')}</Code>;
}

/** One edit of MultiEdit: the change, then every field of it beside the two texts. */
function Edit({ edit }: { edit: Input }) {
  const { old_string: removed, new_string: added, ...rest } = edit;
  return (
    <>
      <Diff removed={removed as string} added={added as string} />
      {Object.entries(rest).map(([name, value]) => <Named key={name} name={name} value={value} />)}
    </>
  );
}

const isEditList = (value: unknown): value is Input[] => Array.isArray(value)
  && value.every((edit) => isObject(edit) && typeof edit.old_string === 'string' && typeof edit.new_string === 'string');

export default function ToolInput({ tool, input }: { tool: string; input: Input }) {
  const laidOut = Object.prototype.hasOwnProperty.call(LAID_OUT, tool) ? LAID_OUT[tool].filter((name) => typeof input[name] === 'string') : null;
  if (!laidOut || (tool === 'MultiEdit' && !isEditList(input.edits))) {
    return <div className="chat-request-input"><Code><VisibleText text={whole(input)} /></Code></div>;
  }

  const has = (name: string) => laidOut.includes(name);
  const text = (name: string) => (has(name) ? input[name] as string : undefined);
  const edits = tool === 'MultiEdit' ? input.edits as Input[] : null;
  const path = text('file_path') ?? text('notebook_path');
  const content = text('content') ?? text('new_source');
  const rest = Object.entries(input).filter(([name]) => !has(name) && !(edits && name === 'edits'));

  return (
    <div className="chat-request-input">
      {has('description') && <p><VisibleText text={text('description')!} oneLine /></p>}
      {path !== undefined && (
        <div className="chat-request-field">
          <span className="chat-request-name">{has('file_path') ? 'file_path' : 'notebook_path'}</span>
          <code className="chat-request-path"><VisibleText text={path} oneLine /></code>
        </div>
      )}
      {has('command') && <Code><VisibleText text={text('command')!} /></Code>}
      {(has('old_string') || has('new_string')) && <Diff removed={text('old_string')} added={text('new_string')} />}
      {edits?.map((edit, index) => <Edit key={index} edit={edit} />)}
      {content !== undefined && <Diff added={content} />}
      {rest.map(([name, value]) => <Named key={name} name={name} value={value} />)}
    </div>
  );
}
