// チャット内での AskUserQuestion 回答（Issue #338 選択肢タップ）を、LLM も実 Claude Code も
// 起動せずに一本の経路として検証する。
//
// hook（harness/hooks/azito-question.sh）自体は Claude Code の PreToolUse イベント（AskUserQuestion）でしか
// 発火しないため E2E からは起こせない。代わりに、その hook が投げるのと同じ HTTP リクエスト
// （content と質問の ID 付き POST /api/webhooks/agent-interaction）をハーネスから直接注入する — 検証したいのは
// 「質問内容付きシグナル → チャットの回答カード → 押した選択肢の数字キーがペインへ届く →
//  ログ確定で回答済みカードに置き換わる」という経路であって、hook のペイン特定ロジックではない。
//
// 「ペインへ届いた」ことは偽エージェントの入力記録（fake-agent の第3引数）で確かめる。画面表示に
// 頼らないので、tmux の描画タイミングに左右されない。

import { test, expect } from '../fixtures/test';
import { FakeAskPanel } from '../../packages/server/src/modules/transcripts/fakeAskPanel';
import { createTranscriptFixture } from '../fixtures/transcript';

const TMUX_SESSION = 'e2e-qa';
const QUESTION = 'どちらの方針で進めますか?';
const OPTION_KEEP = 'このまま進める';
const OPTION_STOP = 'いったん止める';
/** 質問の識別子。シグナルと、あとで追記する回答の tool_result で同じ値を使う（回答済みかどうかはこの ID で決まる）。 */
const TOOL_USE_ID = 'toolu_e2e_question';

/** 数字キーがペインに届くまでに許す最大遅延（HTTP 往復 + tmux send-keys + 偽エージェントの追記）。 */
const KEYSTROKE_BUDGET_MS = 10_000;

test('チャットの選択肢タップで AskUserQuestion に回答できる', async ({ app, harness }) => {
  const label = 'e2e-answer';
  // 非 ASCII だけの名前は slug が他スペックのプロジェクトと衝突する（projects.slug は UNIQUE）ため、
  // ASCII で一意な名前にする。
  const projectId = await harness.createProject('e2e-chat-answer');

  // 偽エージェント → セッション JSONL の順に用意する（プロセス起動より後にセッションが更新される、
  // 実運用と同じ前後関係にするため）。in_progress = 末尾がユーザー発話 = 応答待ちの体裁で、
  // pendingInteraction のゲート（tailState === 'in_progress'）を満たす。
  const agent = await harness.startFakeAgent(TMUX_SESSION, 'answer', { supervised: false, recordInput: true });
  const fixture = createTranscriptFixture(harness.claudeConfigDir, '-e2e-answer');
  fixture.write('in_progress');
  const windowId = await harness.registerAgentWindow(projectId, agent.target, { label, agentSessionId: fixture.sessionId });

  // 実 Claude Code の選択画面。ハブはこれを読めたときだけ、チャットから答えられるようにする。
  const rule = '─'.repeat(60);
  agent.showScreen([rule, ' ☐ 方針', '', QUESTION, '', `❯ 1. ${OPTION_KEEP}`, `  2. ${OPTION_STOP}`, '     確認してから再開する', '  3. Type something.', rule,
    '  4. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n'));

  // hook 相当の content 付きシグナル。
  await harness.sendInteractionSignal(agent.target, {
    toolName: 'AskUserQuestion',
    questions: [
      {
        question: QUESTION,
        header: '方針',
        multiSelect: false,
        options: [{ label: OPTION_KEEP }, { label: OPTION_STOP, description: '確認してから再開する' }],
      },
    ],
  }, TOOL_USE_ID);

  // ウィンドウをチャット表示で開く（端末 WS を張らずに ConversationView へ入るための既定値）。
  await app.addInitScript(([id]) => {
    localStorage.setItem(`azito.windowView.${id}`, 'chat');
  }, [windowId]);

  await app.goto(`${harness.baseUrl}/workspace/${projectId}`);
  await app.getByPlaceholder('タイトル・ID・ブランチで検索…').fill(label);
  await app.locator('.row-hover').filter({ hasText: new RegExp(`W-${windowId}(?!\\d)`) }).first().click();

  // 回答可能な質問カード（バナーではない）が出る。
  await expect(app.getByText(QUESTION)).toBeVisible();
  const stop = app.getByRole('radio', { name: new RegExp(OPTION_STOP) });
  await expect(stop).toBeEnabled();
  await expect(app.getByText('エージェントが入力を待っています', { exact: false })).toHaveCount(0);

  // 選んだだけでは送らず、送信ボタンでペインに '2' が届く。
  await stop.click();
  expect(agent.readInput()).toBe('');
  await app.getByRole('button', { name: '送信', exact: true }).first().click();
  await expect(app.getByText('回答を送信しました…')).toBeVisible();
  await expect.poll(() => agent.readInput(), { timeout: KEYSTROKE_BUDGET_MS }).toContain('2');

  // ログ確定（回答済みの interaction エントリ）で、送信中カードが正典の回答済みカードへ置き換わる。
  fixture.appendAnsweredQuestion(QUESTION, [OPTION_KEEP, OPTION_STOP], OPTION_STOP, TOOL_USE_ID);
  await expect(app.getByText('回答を送信しました…')).toHaveCount(0);
  await expect(app.getByText(QUESTION)).toBeVisible();

  await harness.deleteWindow(windowId);
});

// Claude Code 2.1.355 以降の画面: 複数の質問・複数選択を、チャットでまとめて選んで 1 回で送る。画面は、届いたキーのとおりに進む。
test('チャットで複数の質問にまとめて回答できる', async ({ app, harness }) => {
  const label = 'e2e-answer-set';
  const projectId = await harness.createProject('e2e-chat-answer-set');
  const agent = await harness.startFakeAgent('e2e-qa-set', 'answer-set', { supervised: false, recordInput: true });
  const fixture = createTranscriptFixture(harness.claudeConfigDir, '-e2e-answer-set');
  fixture.write('in_progress');
  const windowId = await harness.registerAgentWindow(projectId, agent.target, { label, agentSessionId: fixture.sessionId });
  const content = { toolName: 'AskUserQuestion', questions: [
    { question: '好きな季節は？', header: '季節', multiSelect: false, options: [{ label: '春', description: '暖かい' }, { label: '夏', description: '暑い' }] },
    { question: '好きな飲み物は？', header: '飲み物', multiSelect: true, options: [{ label: '水' }, { label: 'お茶' }, { label: 'コーヒー' }] },
  ] };
  const panel = new FakeAskPanel(content, 60);
  agent.showScreen(panel.render());
  let handled = 0;
  const terminal = setInterval(() => {
    const keys = agent.readInput().match(/\x1b[[O][CD]|[1-9]/g) ?? [];
    if (keys.length === handled) return;
    for (const key of keys.slice(handled)) panel.press(key.endsWith('C') ? 'Right' : key.endsWith('D') ? 'Left' : key as '1');
    handled = keys.length;
    agent.showScreen(panel.submitted ? '回答を受け取りました' : panel.render());
  }, 50);
  try {
    await harness.sendInteractionSignal(agent.target, content, 'toolu_e2e_set');
    await app.addInitScript(([id]) => { localStorage.setItem(`azito.windowView.${id}`, 'chat'); }, [windowId]);
    await app.goto(`${harness.baseUrl}/workspace/${projectId}`);
    await app.getByPlaceholder('タイトル・ID・ブランチで検索…').fill(label);
    await app.locator('.row-hover').filter({ hasText: new RegExp(`W-${windowId}(?!\\d)`) }).first().click();

    const send = app.getByRole('button', { name: '送信', exact: true }).first();
    await app.getByRole('radio', { name: /夏/ }).click();
    await expect(send).toHaveAttribute('aria-disabled', 'true');
    await app.getByRole('checkbox', { name: /水/ }).click();
    await app.getByRole('checkbox', { name: /コーヒー/ }).click();
    await send.click();
    await expect(app.getByText('回答を送信しました…')).toBeVisible();
    await expect.poll(() => panel.submitted, { timeout: KEYSTROKE_BUDGET_MS }).toEqual([[2], [1, 3]]);
  } finally {
    clearInterval(terminal);
  }
  await harness.deleteWindow(windowId);
});
