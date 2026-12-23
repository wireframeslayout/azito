import type { InteractionContent } from '../notifications/interactionContent';
import type { SequenceKey } from './answerSequence';

/** For tests: the Ask panel of Claude Code 2.1.356, drawn and driven as the fixtures `blocked-ask-tabs-*` / `blocked-ask-multiselect-*` show it. */
export class FakeAskPanel {
  readonly pressed: SequenceKey[] = [];
  tab = 0;
  /** The row under the cursor: an option, then the free input, then the button. */
  row = 0;
  /** What was typed into the free input. */
  typed = '';
  submitted: number[][] | null = null;
  readonly chosen: number[][];
  /** Called before a key takes effect; false swallows the key. */
  onKey: (key: SequenceKey) => boolean = () => true;

  constructor(readonly content: InteractionContent, private readonly width = 80) {
    this.chosen = content.questions.map(() => []);
  }

  private get hasTabs(): boolean { return this.content.questions.length > 1; }
  private get question() { return this.content.questions[this.tab]; }

  press(key: SequenceKey): void {
    this.pressed.push(key);
    if (!this.onKey(key)) return;
    if (!this.question) {
      if (key === '1') this.submitted = this.chosen.map((numbers) => [...numbers]);
      if (key === 'Left') this.moveTo(this.tab - 1);
      return;
    }
    const { length } = this.question.options;
    if (key === 'Up') { this.row = Math.max(0, this.row - 1); return; }
    if (this.row === length) { if (/\d/.test(key)) this.typed += key; return; }
    if (this.row > length && key !== 'Enter' && key !== 'Left') return;
    if (key === 'Left') { if (this.tab > 0) this.moveTo(this.tab - 1); return; }
    if (key === 'Right') { if (this.hasTabs) this.moveTo(this.tab + 1); else this.row = this.question.options.length + 1; return; }
    if (key === 'Enter') { if (this.row === this.question.options.length + 1) this.submitted = this.chosen.map((numbers) => [...numbers]); return; }
    const number = Number(key);
    if (number > this.question.options.length) return;
    const chosen = this.chosen[this.tab];
    if (!this.question.multiSelect) { this.chosen[this.tab] = [number]; this.moveTo(this.tab + 1); }
    else this.chosen[this.tab] = chosen.includes(number) ? chosen.filter((other) => other !== number) : [...chosen, number];
  }

  private moveTo(tab: number): void {
    this.tab = tab;
    this.row = Math.max(0, (this.chosen[tab]?.[0] ?? 1) - 1);
  }

  private wrap(text: string, indent: string, bar = ''): string[] {
    const room = this.width - 2 - indent.length - bar.length;
    const lines: string[] = [];
    for (let at = 0; at < text.length; at += room) lines.push(`${indent}${bar}${text.slice(at, at + room)}`);
    return lines;
  }

  render(): string {
    const { questions } = this.content;
    const tabs = questions.map((question, index) => question.header + (this.chosen[index].length ? ' ✔' : '')).join('   ');
    const header = this.hasTabs ? `  Ask  ${tabs}   Submit` : `  Ask · ${questions[0].header}`;
    const frame = (lines: string[], hint: string) => ['old output', '', '─'.repeat(this.width), header, '', ...lines, '', `  ${hint} · esc to cancel`, ''].join('\n');
    if (!this.question) {
      return frame([...questions.map((question, index) => `  ${question.header}:  ${this.chosen[index].map((number) => question.options[number - 1].label).join(', ')}`), '', '  ❯ 1. Submit answers', '    2. Cancel'], 'enter to select');
    }
    const { question, options, multiSelect } = this.question;
    const mark = (index: number) => (this.row === index ? '  ❯ ' : '    ');
    const isLong = question.length > this.width - 4;
    const chosen = this.chosen[this.tab];
    return frame([
      ...this.wrap(question, '  ', isLong ? '│ ' : ''),
      ...options.flatMap(({ label, description }, index) => {
        const isChosen = chosen.includes(index + 1);
        return [`${mark(index)}${index + 1}. ${multiSelect ? `[${isChosen ? '✔' : ' '}] ` : ''}${label}${!multiSelect && isChosen ? ' ✔' : ''}`, ...(description ? this.wrap(description, multiSelect ? '           ' : '       ') : [])];
      }),
      `${mark(options.length)}${options.length + 1}. ${multiSelect ? '[ ] ' : ''}${this.typed || 'Type something else'}`,
      ...(multiSelect ? [`${mark(options.length + 1)}   ${this.hasTabs ? 'Next' : 'Submit'}`] : []),
    ], multiSelect ? 'space to toggle' : 'enter to select');
  }
}
