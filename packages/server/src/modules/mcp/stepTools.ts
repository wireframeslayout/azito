// The tool a workflow step's agent reports with. Which step it is comes from the conversation of the key (`access.sessionId`),
// never from an argument, and only a conversation with a step running is shown it.
import { z } from 'zod';
import type { StepReportInput, StepReports } from '../workflows/steps/runtime/StepReports';
import type { SessionAccess } from './wikiTools';

export type StepToolServices = Pick<StepReports, 'hasRunningStep'> & {
  report(sessionId: number, input: StepReportInput): unknown;
};

const stepReportInput = z.object({
  code: z.string().min(1).describe('The code written in the latest step message you were given.'),
  outcome: z.enum(['done', 'failed', 'question']).describe('"done", "failed" (give `reason`) or "question" (give `question`).'),
  summary: z.string().min(1).describe('What was done or found, at most 4,000 characters. The next steps are given it.'),
  reason: z.string().optional().describe('Why the step failed.'),
  question: z.string().optional().describe('What the user has to answer. The answer arrives as your next message.'),
  choice: z.string().optional().describe('Only for an evaluation step, whose message lists the answers: the one you choose, with "done". Leave it out for any other step.'),
});

export const STEP_REPORT_TOOL = {
  name: 'step_report',
  description: 'Report the result of the workflow step this conversation carries out. Call it once, when the step is over, '
    + 'and then end your reply.',
  input: stepReportInput,
  run: (steps: StepToolServices, access: SessionAccess, args: z.output<typeof stepReportInput>): unknown => steps.report(access.sessionId, args),
};
