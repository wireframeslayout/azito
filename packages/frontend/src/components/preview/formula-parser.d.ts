declare module '@fortune-sheet/formula-parser' {
  export class Parser {
    on(event: string, listener: (...args: never[]) => void): void;
    parse(formula: string): { error: string | null; result: unknown };
  }
}
