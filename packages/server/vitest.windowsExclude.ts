/**
 * Windows の CI（`Unit tests (Windows)`）でまだ通らない unit テストファイル。
 * ファイル名は変えずに、ここで外して理由を書く。Windows 対応（#379 の P2〜P9、#369〜#372）が進むたびに減らす。
 * 一部のケースだけが原因のファイルはここではなく、該当ケースの `it.skipIf(process.platform === 'win32')` で外している
 * （理由はそのコメント）。ここに載るのは、ファイルの読み込み時またはほぼ全ケースが Windows で成立しないものだけ。
 * vitest.config.ts は Windows のときだけ unit プロジェクトの exclude にこれを足す（Linux / macOS には影響しない）。
 */
export interface WindowsExcludeEntry {
  /** packages/server からの相対パス（スラッシュ区切り）。 */
  file: string;
  reason: string;
}

export const WINDOWS_EXCLUDED_UNIT_TESTS: readonly WindowsExcludeEntry[] = [
  {
    file: 'src/modules/system/misao/MisaoAgentInstaller.test.ts',
    reason: 'home の安全パス検査が C:\\ を拒否する POSIX 前提。systemd やバックグラウンドプロセスを起動する多くのケースが落ち、ワーカーが EPIPE で異常終了する（ケース単位の skip を重ねても収まらなかった）',
  },
  {
    file: 'src/modules/system/misao/MisaoServiceService.test.ts',
    reason: 'win32 の misao バイナリは同梱されるが、導入・常駐は未実装（systemd / launchd 前提のフェイクと POSIX パスで組んだテスト）',
  },
  {
    file: 'src/modules/system/misao/MisaoServiceService.launchd.test.ts',
    reason: 'POSIX パス前提（launchd の prefix に \\ を含められない）。全ケースが対象（gui あり / なしの両方）',
  },
  {
    file: 'src/cli/installScript.test.ts',
    reason: 'install.sh を bash で動かし、uname / node / systemctl の代わりに実行ファイルの stub を PATH に置く POSIX 前提',
  },
  {
    file: 'src/modules/transcripts/agentTranscript.integration.test.ts',
    reason: '/bin/sleep を claude の代わりに symlink して実エージェントを起動する POSIX 前提（ファイル全体が 1 つの統合シナリオ）',
  },
  {
    file: 'src/modules/sessions/sessions.test.ts',
    reason: 'ランナーを detached で起こす POSIX の経路の試験（Windows の起動はタスク スケジューラ。scripts/smoke-runner-win32.ts で実機を確かめる）',
  },
  {
    file: 'src/modules/sessions/sessionFaults.test.ts',
    reason: '同上。ハブ役とランナーを SIGKILL で終わらせる POSIX の試験',
  },
  {
    file: 'src/modules/sessions/sessionLifecycle.test.ts',
    reason: 'sessions.test.ts と同じ。ランナーを POSIX の経路で起こし、SIGKILL で終わらせる試験',
  },
  {
    file: 'src/modules/sessions/requests.test.ts',
    reason: 'sessions.test.ts と同じ。ランナーを POSIX の経路で起こし、SIGKILL で終わらせる試験',
  },
  {
    file: 'src/modules/sessions/sessionSlowHost.test.ts',
    reason: 'sessions.test.ts と同じ。ランナーを POSIX の経路で起こし、SIGKILL で終わらせる試験',
  },
  {
    file: 'src/modules/sessions/perTurnHarness.test.ts',
    reason: 'sessions.test.ts と同じ。ランナーを POSIX の経路で起こす試験',
  },
  {
    file: 'src/modules/sessions/onAgent.sessions.test.ts',
    reason: 'sessions.test.ts を agent の経路で回す（同じ POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.sessionFaults.test.ts',
    reason: 'sessionFaults.test.ts を agent の経路で回す（同じ POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.sessionLifecycle.test.ts',
    reason: 'sessionLifecycle.test.ts を agent の経路で回す（同じ POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.sessionForks.test.ts',
    reason: 'sessionForks.test.ts を agent の経路で回す（テスト用の agent が process.getuid を使う POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.requests.test.ts',
    reason: 'requests.test.ts を agent の経路で回す（同じ POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.configDir.test.ts',
    reason: '/proc から claude の環境を読み、agent の経路でランナーを起こす（POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.movedHub.test.ts',
    reason: 'agent の経路でランナーを POSIX の経路で起こす（POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.network.test.ts',
    reason: 'agent の経路でランナーを POSIX の経路で起こす（POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.ready.test.ts',
    reason: 'agent の経路でランナーを POSIX の経路で起こす（POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.serverChange.test.ts',
    reason: 'agent の経路でランナーを POSIX の経路で起こす（POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/stopInFlight.test.ts',
    reason: 'sessions.test.ts と同じ。ランナーを POSIX の経路で起こし、SIGKILL で終わらせる試験',
  },
  {
    file: 'src/modules/sessions/onAgent.harness.test.ts',
    reason: 'ほかの onAgent.* と同じく、テスト用の agent が POSIX の前提（process.getuid、フォルダーの symlink）',
  },
  {
    file: 'src/modules/sessions/onAgent.sessionHandoff.test.ts',
    reason: 'sessionHandoff.test.ts を agent の経路で回す（同じ POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.mcp.test.ts',
    reason: 'agent の経路でランナーを POSIX の経路で起こし、/proc を読む（POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.removal.test.ts',
    reason: 'agent の経路でランナーを POSIX の経路で起こす（POSIX の前提）',
  },
  {
    file: 'src/modules/sessions/onAgent.rollback.test.ts',
    reason: 'agent の経路でランナーを POSIX の経路で起こす（POSIX の前提）',
  },
  {
    file: 'src/agent/runnerRelay.test.ts',
    reason: 'Unix のソケットを中継の先にする。agent の会話は Windows ではまだ開いていない',
  },
  {
    file: 'src/cli/hubBundleOutput.test.ts',
    reason: '秘密のファイルを POSIX の権限で作る。Windows の束ねた版は「Hub bundle (Windows)」で確かめる',
  },
  {
    file: 'src/modules/sessions/sessionHandoff.test.ts',
    reason: 'sessions.test.ts と同じ。ランナーと端末の見本を POSIX の経路で起こす試験',
  },
  {
    file: 'src/modules/sessions/threadPutAway.test.ts',
    reason: 'sessions.test.ts と同じ。ランナーと端末の見本を POSIX の経路で起こす試験',
  },
  {
    file: 'src/modules/sessions/adoptWindow.test.ts',
    reason: 'sessionHandoff.test.ts と同じ偽の端末（sh）を使う。Git for Windows の sh はもう 1 つ sh を起こし、「ほかに動いているもの」に数えられる',
  },
  {
    file: 'src/modules/sessions/adoptWindow.messaging.test.ts',
    reason: 'adoptWindow.test.ts と同じ偽の端末（sh）を使う',
  },
  {
    file: 'src/modules/sessions/unseenHandback.test.ts',
    reason: 'sessionHandoff.test.ts と同じ偽の端末（sh）を使う',
  },
];
