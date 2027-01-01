interface Check {
  runId: number;
  controller: AbortController;
  done: Promise<void>;
}

/** The checks of push steps under way: one a row at a time, called off with its run or with the hub. */
export class PushChecks {
  private checks = new Map<number, Check>();

  /** A row that is being checked is not checked a second time: the check under way is what is waited for. */
  run(runId: number, rowId: number, work: (calledOff: AbortSignal) => Promise<void>): Promise<void> {
    const under = this.checks.get(rowId);
    if (under) return under.done;
    const controller = new AbortController();
    const done = work(controller.signal).finally(() => {
      if (this.checks.get(rowId)?.controller === controller) this.checks.delete(rowId);
    });
    this.checks.set(rowId, { runId, controller, done });
    return done;
  }

  pendingOf(runId: number): Array<Promise<void>> {
    return [...this.checks.values()].filter((check) => check.runId === runId).map((check) => check.done);
  }

  /** What is called off is forgotten at once: a row may be given a new check while the old one still ends. */
  abortRun(runId: number): void {
    for (const [rowId, check] of this.checks) {
      if (check.runId !== runId) continue;
      check.controller.abort();
      this.checks.delete(rowId);
    }
  }

  abortAll(): void {
    for (const check of this.checks.values()) check.controller.abort();
    this.checks.clear();
  }
}
