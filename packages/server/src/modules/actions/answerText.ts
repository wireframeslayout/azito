import type { Action } from './Action';

const LINE_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;

/** For what an agent wrote: on one line, and never at the start of one. */
const oneLine = (text: string): string => text.replace(/[\s\u0085]+/g, ' ').trim();

function chosen({ id, options, answer }: Action): string {
  if (answer!.action === 'done') return '済み';
  if (answer!.action === 'comment') return '選択肢以外の答え';
  const { optionId } = answer!;
  const option = options.find((item) => item.id === optionId);
  if (!option) throw new Error(`Action ${id} was answered with an option it does not have`);
  return oneLine(option.label);
}

/**
 * The message the hub hands to the conversation that asked. Every line of the user's comment is quoted, so that none reads
 * as the start of another answer.
 */
export function answerText(action: Action): string {
  const { comment } = action.answer!;
  return [
    `[AZITO] 確認への答え（id: ${action.requestId}）`,
    `題: ${oneLine(action.title)}`,
    `答え: ${chosen(action)}`,
    ...(comment === undefined ? [] : ['補足:', ...comment.split(LINE_BREAK).map((line) => `> ${line}`)]),
  ].join('\n');
}
