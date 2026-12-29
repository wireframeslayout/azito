import { claudeDefinition } from './claudeDriver';
import type { HarnessDefinition } from './HarnessDriver';

/** The harnesses the shipped runner can run. */
export const HARNESS_DRIVERS: readonly HarnessDefinition[] = [claudeDefinition];
