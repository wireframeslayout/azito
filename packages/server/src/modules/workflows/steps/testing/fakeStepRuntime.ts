import type { StepRuntime, StepStart } from '../StepRuntime';

/** A partner that only writes down what it is asked. `failStart` / `failAnswer` make it refuse. */
export class FakeStepRuntime implements StepRuntime {
  readonly starts: StepStart[] = [];
  readonly answers: Array<[number, string]> = [];
  readonly cancels: number[] = [];
  failStart: (start: StepStart) => Error | null = () => null;
  failAnswer: Error | null = null;
  onStart: (start: StepStart) => Promise<void> = async () => undefined;

  async start(step: StepStart): Promise<void> {
    this.starts.push(step);
    const failure = this.failStart(step);
    if (failure) throw failure;
    await this.onStart(step);
  }

  async answer(stepRowId: number, answer: string): Promise<void> {
    if (this.failAnswer) throw this.failAnswer;
    this.answers.push([stepRowId, answer]);
  }

  async cancel(stepRowId: number): Promise<void> {
    this.cancels.push(stepRowId);
  }

  /** `step#attempt.lane` of every request, in order. */
  asked(): string[] {
    return this.starts.map((s) => `${s.stepId}#${s.attempt}.${s.lane}`);
  }
}
