// Unit の実行中・停止直後にタスクやプロジェクトを消しても、ハブが落ちないことを確かめる。
// 消えたタスクへの書き込みは、実行の輪・タイマー・知らせの中から起きる（本物のハブと隔離 tmux、偽のワーカー）。

import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../fixtures/test';
import { sleep } from '../fixtures/harness';
import type { Harness } from '../fixtures/harness';
import { createGitRepo, shellQuote } from '../fixtures/scriptedTask';

const TASK_AGENT_PATH = path.join(__dirname, '..', 'fixtures', 'fake-agent', 'task-agent');
const NO_SUBAGENT = { enabled: false, provider: '', model: '' };
/** 待ち受けの心拍（10 秒）が一度は回る長さ。 */
const AFTER_MS = 12_000;

test.describe.configure({ timeout: 180_000 });

async function running(harness: Harness, repo: string, name: string): Promise<{ projectId: number; unitId: number; taskId: number }> {
  const { id: projectId } = await harness.api<{ id: number }>('/projects', { method: 'POST', body: JSON.stringify({ name }) });
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: repo }) });
  const { id: unitId } = await harness.api<{ id: number }>('/units', {
    method: 'POST',
    body: JSON.stringify({
      name, worker_type: 'generic', worker_extra_args: `${shellQuote(process.execPath)} ${shellQuote(TASK_AGENT_PATH)}`,
      phase_config: Object.fromEntries(['planning', 'reviewing', 'testing', 'pushing'].map((phase) => [phase, { enabled: false }])),
      review_subagent: NO_SUBAGENT, implement_subagent: NO_SUBAGENT,
    }),
  });
  const { id: taskId } = await harness.api<{ id: number }>('/tasks', {
    method: 'POST',
    body: JSON.stringify({ project_id: projectId, unit_id: unitId, server_name: 'local', title: name, description: 'e2e', base_branch: 'main', skip_pr: true }),
  });
  await harness.api(`/units/${unitId}/execute`, { method: 'POST', body: JSON.stringify({ taskId, force: true }) });
  return { projectId, unitId, taskId };
}

/** 消えた行への書き込みが起きるだけの時間を置いて、ハブが同じプロセスのまま応えることを見る。 */
async function expectAlive(harness: Harness): Promise<void> {
  await sleep(AFTER_MS);
  await expect(harness.api('/health')).resolves.toBeDefined();
}

for (const wait of [0, 100, 1000, 2000]) {
  test(`実行を始めて ${wait}ms でタスクを消しても、ハブは落ちない`, async ({ harness }) => {
    const repo = createGitRepo();
    try {
      const { taskId } = await running(harness, repo, `delete-after-${wait}`);
      await sleep(wait);
      await harness.api(`/tasks/${taskId}`, { method: 'DELETE' });
      await expectAlive(harness);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
}

test('止めて 9 秒待ってからタスクを消しても、ハブは落ちない', async ({ harness }) => {
  const repo = createGitRepo();
  try {
    const { unitId, taskId } = await running(harness, repo, 'stop-then-delete');
    await harness.api(`/units/${unitId}/stop`, { method: 'POST', body: JSON.stringify({ taskId }) });
    await sleep(9000);
    await harness.api(`/tasks/${taskId}`, { method: 'DELETE' });
    await expectAlive(harness);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('実行を始めてすぐプロジェクトを消しても、ハブは落ちない', async ({ harness }) => {
  const repo = createGitRepo();
  try {
    const { projectId } = await running(harness, repo, 'delete-project');
    await sleep(100);
    await harness.api(`/projects/${projectId}`, { method: 'DELETE' });
    await expectAlive(harness);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
