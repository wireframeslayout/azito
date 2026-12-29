import type { ProcessInfo } from '../processInspect';

/** How the processes of one harness (the program that runs the AI) are told apart where its conversations run. */
export interface HarnessProcesses {
  /** What a message about one of its processes calls it. */
  programName: string;
  /** The program itself, for what may be ENDED: narrower than `isCommand`. */
  isProcess(argv: string[]): boolean;
  /** Names the program: enough to refuse a start, never to end anything. */
  isCommand(argv: string[]): boolean;
  /** Whether a process whose command line cannot be read may be it. */
  mayBe(info: ProcessInfo): boolean;
  /** Opened to create or continue one of these conversations. */
  opensConversation(argv: string[], ids: ReadonlySet<string>): boolean;
}

/** What the machine of a conversation needs to know of its harness to start it. */
export interface HostHarness extends HarnessProcesses {
  /** As `RunnerSpec.harness` names it. */
  name: string;
  command: string[];
  env(platform: NodeJS.Platform, source: Record<string, string | undefined>, configDir: string | null): Record<string, string>;
  /** The configuration folder this environment of the machine names; null when it names none. */
  configDir(source: Record<string, string | undefined>): string | null;
  /** The arguments that give it the hub's tools, described in `configFile`. */
  toolsArgs(configFile: string): string[];
}
