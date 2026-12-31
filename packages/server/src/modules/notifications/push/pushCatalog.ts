type PushLang = 'ja' | 'en';

interface PushMessage {
  title: string;
  body: string;
}

const catalog = {
  en: {
    'test':                  { title: 'AZITO: Test Notification',  body: 'Push notifications are working!' },
    'task.done':             { title: 'AZITO: Task Completed',     body: 'Task "{{taskTitle}}" completed successfully' },
    'task.error':            { title: 'AZITO: Task Failed',        body: 'Task "{{taskTitle}}" failed' },
    'task.stoppedByUser':    { title: 'AZITO: Task Stopped',       body: 'Task "{{taskTitle}}" was stopped' },
    'task.sendError':        { title: 'AZITO: Task Failed',        body: 'Task "{{taskTitle}}" failed (send error)' },
    'task.workerLaunchFailed': { title: 'AZITO: Task Warning',     body: 'Task "{{taskTitle}}" did not start after a respawn (the CLI likely refused it) — see the task log' },
    'task.codexError':       { title: 'AZITO: Task Failed',        body: 'Task "{{taskTitle}}" failed (codex error)' },
    'task.waitingForHuman':  { title: 'AZITO: Questions',          body: 'Task "{{taskTitle}}" has questions that need your input' },
    'task.phaseReview':      { title: 'AZITO: Plan Review',        body: 'Task "{{taskTitle}}" plan is ready for review' },
    'task.pendingApproval':  { title: 'AZITO: Approval Required',  body: 'Task "{{taskTitle}}" is blocked pending your approval to run' },
    'agent.finished':        { title: 'AZITO: Agent Finished',     body: '{{label}} on {{serverName}} finished' },
    'agent.approvalRequired':{ title: 'AZITO: Approval Required',  body: '{{label}} on {{serverName}} needs approval' },
    'chat.question':         { title: 'AZITO: Question',           body: 'Chat {{label}} on {{serverName}} has a question for you' },
    'chat.permission':       { title: 'AZITO: Approval Required',  body: 'Chat {{label}} on {{serverName}} needs approval' },
    'firewall.blocked':      { title: 'AZITO: Windows Firewall', body: '{{serverName}}: inbound Block rules: {{rules}}. {{commands}}' },
    'firewall.missing_allow': { title: 'AZITO: Windows Firewall', body: '{{serverName}}: no inbound Allow rule could apply. {{commands}}' },
    'agent.idle':            { title: 'AZITO: Agent Idle',         body: '{{label}} became idle on {{serverName}}' },
    'automation.changed':    { title: 'AZITO: Automation Turned Off', body: 'Automation "{{name}}" was turned off because what it runs has changed. Check it and turn it on again' },
    'automation.failures':   { title: 'AZITO: Automation Turned Off', body: 'Automation "{{name}}" was turned off after failing 3 times in a row' },
    'automation.approval':   { title: 'AZITO: Approval Required',  body: 'Automation "{{name}}": issue {{numbers}} waits for your approval before it starts' },
    'automation.issuesUnreadable': { title: 'AZITO: Issues Not Read', body: 'Automation "{{name}}" could not read issues 3 times in a row. It is still on and tries again at the next look' },
  },
  ja: {
    'test':                  { title: 'AZITO: テスト通知',          body: 'プッシュ通知は正常に動作しています' },
    'task.done':             { title: 'AZITO: タスク完了',          body: 'タスク「{{taskTitle}}」が正常に完了しました' },
    'task.error':            { title: 'AZITO: タスク失敗',          body: 'タスク「{{taskTitle}}」が失敗しました' },
    'task.stoppedByUser':    { title: 'AZITO: タスク停止',          body: 'タスク「{{taskTitle}}」が停止されました' },
    'task.sendError':        { title: 'AZITO: タスク失敗',          body: 'タスク「{{taskTitle}}」が失敗しました（送信エラー）' },
    'task.workerLaunchFailed': { title: 'AZITO: タスク警告',         body: 'タスク「{{taskTitle}}」の再起動後に worker が起動しませんでした（CLI に拒否された可能性があります）— タスクログを確認してください' },
    'task.codexError':       { title: 'AZITO: タスク失敗',          body: 'タスク「{{taskTitle}}」が失敗しました（codexエラー）' },
    'task.waitingForHuman':  { title: 'AZITO: 質問あり',            body: 'タスク「{{taskTitle}}」に回答が必要な質問があります' },
    'task.phaseReview':      { title: 'AZITO: 計画レビュー',        body: 'タスク「{{taskTitle}}」の計画がレビュー待ちです' },
    'task.pendingApproval':  { title: 'AZITO: 承認が必要',          body: 'タスク「{{taskTitle}}」が実行の承認待ちで停止しています' },
    'agent.finished':        { title: 'AZITO: エージェント完了',    body: '{{label}}（{{serverName}}）が完了しました' },
    'agent.approvalRequired':{ title: 'AZITO: 承認が必要',          body: '{{label}}（{{serverName}}）が承認を待っています' },
    'chat.question':         { title: 'AZITO: 質問あり',            body: 'チャット {{label}}（{{serverName}}）の回答待ち' },
    'chat.permission':       { title: 'AZITO: 承認が必要',          body: 'チャット {{label}}（{{serverName}}）の承認待ち' },
    'firewall.blocked':      { title: 'AZITO: Windows ファイアウォール', body: '{{serverName}}: 受信 Block 規則: {{rules}}。{{commands}}' },
    'firewall.missing_allow': { title: 'AZITO: Windows ファイアウォール', body: '{{serverName}}: 適用可能な受信 Allow 規則がありません。{{commands}}' },
    'agent.idle':            { title: 'AZITO: エージェント待機',    body: '{{label}}が{{serverName}}上で待機状態になりました' },
    'automation.changed':    { title: 'AZITO: オートメーションを切りました', body: 'オートメーション「{{name}}」は、動かす中身が変わったため切れました。確かめてから入れ直してください' },
    'automation.failures':   { title: 'AZITO: オートメーションを切りました', body: 'オートメーション「{{name}}」は、3 回続けて失敗したため切れました' },
    'automation.approval':   { title: 'AZITO: 承認が必要',          body: 'オートメーション「{{name}}」のイシュー {{numbers}} が、始める前の承認を待っています' },
    'automation.issuesUnreadable': { title: 'AZITO: イシューを読めません', body: 'オートメーション「{{name}}」は、イシューを 3 回続けて読めませんでした。切れていません。次の見回りで続けます' },
  },
} as const;

export type PushMessageKey = keyof typeof catalog.en;

function interpolate(template: string, params: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => params[key] ?? '');
}

export function getPushMessage(
  lang: string,
  key: PushMessageKey,
  params: Record<string, string> = {},
): PushMessage {
  const resolvedLang: PushLang = lang === 'ja' ? 'ja' : 'en';
  const entry = catalog[resolvedLang][key];
  return {
    title: interpolate(entry.title, params),
    body: interpolate(entry.body, params),
  };
}
