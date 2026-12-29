// The runner with the test harness beside the shipped ones: `perTurnRunner.ts <spec file>`.
import { HARNESS_DRIVERS } from '../harness/harnessDrivers';
import { runSession } from '../runSession';
import { perTurnDefinition } from './perTurnHarness';

void runSession(process.argv[2], [...HARNESS_DRIVERS, perTurnDefinition]).then(() => process.exit(0));
