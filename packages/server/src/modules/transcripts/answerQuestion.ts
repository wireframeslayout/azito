import type { FastifyReply } from 'fastify';
import { asPaneHandle } from '@azito/shared';
import type { InteractionMonitor } from '../notifications/InteractionMonitor';
import { pendingQuestionView } from './pendingQuestionView';
import type { AnswerKey, WindowInputService } from './WindowInputService';

export interface AnswerQuestionDeps {
  interactionMonitor: InteractionMonitor;
  windowInputService: WindowInputService;
}

export interface AnswerRequest {
  windowId: number;
  paneId: string;
  /** The picker's fingerprint the chat showed the answer for. */
  fingerprint: string;
  key: AnswerKey;
  /** The question's ID, when the question has one. */
  toolUseId: string | undefined;
}

/**
 * チャットからの回答（window-signal の action: 'answer'）。クレームの検証 → 送る直前の画面確認 → 質問の確保 → 数字キー送出。確保は、画面の確認を始めた時点の質問（世代）にだけ当てはまる（確認の間に別の質問が開いたら 409 `question_not_current`、何も送らない）。
 *
 * 画面の確認は「いまのピッカーの指紋が、送り手の見ていたものと完全に一致する」こと（`WindowInputService.verifyAnswerScreen`）。一致しなければ番号は送らず、
 * 読み直した内容を添えて 409 `question_screen_changed`（送り手は表示を差し替えて選び直させる）。画面を読めない・判断できない・まだ一度もピッカーを
 * 見ていない（フックはピッカーより先に届くので、まだ描かれていないだけかもしれない）ときは、質問はそのままで 503 `question_screen_unreadable`（送り直せる）。
 * 画面が確かにピッカーでなく、一度は見ていれば、質問を閉じて 409 `question_screen_gone`。送出で例外・窓の消失になったときは、質問を元に戻す
 * （キーが届いていないのに閉じた扱いにしない）。
 */
export async function answerQuestion(reply: FastifyReply, deps: AnswerQuestionDeps, request: AnswerRequest): Promise<FastifyReply | { ok: true }> {
  const { interactionMonitor, windowInputService } = deps;
  const { windowId, paneId, fingerprint, key, toolUseId } = request;
  const paneIndex = await windowInputService.resolvePaneIndex(windowId, paneId);
  if (paneIndex === 'window_not_found') return reply.status(404).send({ error: 'Window not found' });
  if (paneIndex === 'pane_not_found') return reply.status(404).send({ error: 'Pane not found' });

  const claim = { toolUseId, optionNumber: Number(key), paneIndex };
  if (!interactionMonitor.isAnswerClaimable(windowId, claim)) return reply.status(409).send({ error: 'question_not_current' });
  // 画面を読んでいる間に別の質問（ID の無いものも含む）が開いたときに、その結果を当てはめないよう、確認を始める時点の世代を持つ（直前の判定と同じ同期の 1 ステップ）。
  const generation = interactionMonitor.getPendingSnapshot(windowId)?.generation;
  if (generation === undefined) return reply.status(409).send({ error: 'question_not_current' });
  const observed = { generation, paneIndex };

  const verdict = await windowInputService.verifyAnswerScreen(windowId, asPaneHandle(paneId), fingerprint, claim.optionNumber);
  if (verdict.kind === 'window_not_found') return reply.status(404).send({ error: 'Window not found' });
  if (verdict.kind === 'pane_not_found') return reply.status(404).send({ error: 'Pane not found' });
  if (verdict.kind === 'screen_unavailable') return reply.status(503).send({ error: 'question_screen_unreadable' });
  if (verdict.kind === 'option_out_of_range') return reply.status(400).send({ error: 'option_out_of_range' });
  if (verdict.kind === 'changed') {
    // 読み直したピッカーを、いま見せるものとして記録する（次の読み取りでも同じ内容を返す）。
    interactionMonitor.applyScreenProbe(windowId, generation, { kind: 'shown', screen: verdict.screen });
    const snapshot = interactionMonitor.getPendingSnapshot(windowId);
    const pendingQuestion = snapshot === undefined ? undefined : pendingQuestionView(snapshot);
    return reply.status(409).send({ error: 'question_screen_changed', ...(pendingQuestion === undefined ? {} : { pendingQuestion }) });
  }
  if (verdict.kind === 'not_question_screen') {
    // ピッカーをまだ一度も見ていない質問は、まだ描かれていないだけかもしれない。閉じずに、送り直せる 503 を返す。
    const closed = interactionMonitor.closeIfPickerSeen(windowId, observed);
    if (closed === 'not_seen') return reply.status(503).send({ error: 'question_screen_unreadable' });
    return reply.status(409).send({ error: 'question_screen_gone' });
  }
  // 確認の間に別の質問（ID の無いものも含む）が開いていたら、その質問を消費せず、何も送らない。
  if (!interactionMonitor.notePickerSeen(windowId, observed)) return reply.status(409).send({ error: 'question_not_current' });

  const ticket = interactionMonitor.claimPendingAnswer(windowId, claim, generation);
  if (!ticket) return reply.status(409).send({ error: 'question_not_current' });
  let result: 'ok' | 'window_not_found';
  try {
    result = await windowInputService.sendAnswerKey(windowId, asPaneHandle(paneId), key);
  } catch (err) {
    ticket.restore();
    throw err;
  }
  if (result !== 'ok') {
    ticket.restore();
    return reply.status(404).send({ error: 'Window not found' });
  }
  return { ok: true };
}
