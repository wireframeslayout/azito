import { SessionError } from './Session';

/** The hub began to stop while this was under way: it goes no further, and writes nothing. */
export class HubStoppingError extends SessionError {
  constructor() {
    super(409, 'hub_stopping', 'The hub is stopping');
  }
}

/**
 * The one place a stop of the hub is looked at when an answer from a machine or the disk comes back: what was asked before
 * the stop does not go on to the database after it, however late the answer is.
 */
export function stopGate(isStopped: () => boolean) {
  const check = (): void => {
    if (isStopped()) throw new HubStoppingError();
  };
  const after = <T>(answer: T): T => {
    if (!(answer instanceof Promise)) return answer;
    return answer.then((value: unknown) => { check(); return value; }, (err: unknown) => { check(); throw err; }) as T;
  };
  return {
    call: <A extends unknown[], R>(ask: (...args: A) => R) => (...args: A): R => after(ask(...args)),
    /** Every method of `target`, but those in `except` (they see to it themselves). */
    object<T extends object>(target: T, except: readonly (keyof T)[] = []): T {
      return new Proxy(target, {
        get(of, property) {
          const member = Reflect.get(of, property) as unknown;
          if (typeof member !== 'function') return member;
          const bound = member.bind(of) as (...args: unknown[]) => unknown;
          return except.includes(property as keyof T) ? bound : (...args: unknown[]) => after(bound(...args));
        },
      });
    },
  };
}

export type StopGate = ReturnType<typeof stopGate>;
