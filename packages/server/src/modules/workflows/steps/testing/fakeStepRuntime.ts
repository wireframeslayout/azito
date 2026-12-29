import type { StepRuntime, StepStart } from '../StepRuntime';

/** A partner that only writes down what it is asked. `failStart` / `failAnswer` / `failCancel` make it refuse. */
export class FakeStepRuntime implements StepRuntime {
  readonly starts: StepStart[] = [];
  readonly answers: Array<[number, string, string]> = [];
  readonly cancels: number[] = [];
  failStart: (start: StepStart) => Error | null = () => null;
  failAnswer: Error | null = null;
  failCancel: Error | null = null;
  onStart: (start: StepStart) => Promise<void> = async () => undefined;
  onAnswer: () => Promise<void> = async () => undefined;
  onCancel: (stepRowId: number) => Promise<void> = async () => undefined;

  async start(step: StepStart): Promise<void> {
    this.starts.push(step);
    await this.onStart(step);
    const failure = this.failStart(step);
    if (failure) throw failure;
  }

  async answer(stepRowId: number, questionId: string, answer: string): Promise<void> {
    await this.onAnswer();
    if (this.failAnswer) throw this.failAnswer;
    this.answers.push([stepRowId, questionId, answer]);
  }

  async cancel(stepRowId: number): Promise<void> {
    this.cancels.push(stepRowId);
    await this.onCancel(stepRowId);
    if (this.failCancel) throw this.failCancel;
  }

  /** `step#attempt.lane` of every request, in order. */
  asked(): string[] {
    return this.starts.map((s) => `${s.stepId}#${s.attempt}.${s.lane}`);
  }
}
