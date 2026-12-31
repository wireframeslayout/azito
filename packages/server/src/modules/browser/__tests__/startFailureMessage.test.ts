import { describe, expect, it } from 'vitest';
import { startFailureMessage } from '../ws/browserHandler';

describe('why the browser could not be started', () => {
  it('names a missing Chromium, with the OS of the machine, the version to install and the words as they were', () => {
    const message = "browserType.launchPersistentContext: Executable doesn't exist at /x/chrome\nrun: npx playwright install";
    expect(startFailureMessage(new Error(message), 'win32', () => '1.2.3'))
      .toEqual({ type: 'error', message, code: 'browser_runtime_missing', hostPlatform: 'win32', playwrightVersion: '1.2.3' });
  });

  it('says nothing more of any other failure', () => {
    expect(startFailureMessage(new Error('profile is locked'), 'linux', () => '1.2.3')).toEqual({ type: 'error', message: 'profile is locked' });
  });
});
