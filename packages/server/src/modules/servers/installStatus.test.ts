import { findChromiumBinaryCommand, probeChromium } from './agent-deploy/BrowserRuntimeInstaller';
import { describe, it, expect } from 'vitest';
import { parseNodeVersion, parseTmuxVersion, parseHarnessCheck, parseTailscaleCheck, parseChromiumInstall } from './installStatusParsers';

describe('install-status parsing', () => {
  describe('node version', () => {
    it('parses v24.x as installed', () => {
      expect(parseNodeVersion('v24.14.0\n')).toEqual({ installed: true, version: 'v24.14.0' });
    });

    it('parses v22.x as installed with warning', () => {
      expect(parseNodeVersion('v22.0.0')).toEqual({ installed: true, version: 'v22.0.0', detail: 'v24+ required' });
    });

    it('returns not installed for empty output', () => {
      expect(parseNodeVersion('')).toEqual({ installed: false, detail: 'node not found' });
    });

    it('handles version with terminal artifacts stripped', () => {
      expect(parseNodeVersion('v24.5.1')).toEqual({ installed: true, version: 'v24.5.1' });
    });
  });

  describe('tmux version', () => {
    it('parses tmux 3.4 as installed', () => {
      expect(parseTmuxVersion('tmux 3.4', 0)).toEqual({ installed: true, version: 'tmux 3.4' });
    });

    it('returns not installed for non-zero exit code', () => {
      expect(parseTmuxVersion('', 127)).toEqual({ installed: false, detail: 'tmux not found' });
    });
  });

  describe('harness check', () => {
    it('detects installed harness', () => {
      expect(parseHarnessCheck('/home/user/.claude/skills/azt-implement\n')).toEqual({ installed: true });
    });

    it('detects missing harness', () => {
      expect(parseHarnessCheck('')).toEqual({ installed: false, detail: 'azt-harness not installed' });
    });
  });

  describe('tailscale check', () => {
    it('detects tailscale with IP', () => {
      expect(parseTailscaleCheck('100.64.0.1\n')).toEqual({ installed: true, version: '100.64.0.1' });
    });

    it('detects missing tailscale', () => {
      expect(parseTailscaleCheck('')).toEqual({ installed: false, detail: 'tailscale not configured' });
    });
  });

  describe('chromium install', () => {
    it('detects installed chromium with build number', () => {
      expect(parseChromiumInstall('/home/user/.cache/ms-playwright/chromium-1234/chrome-linux/chrome\n'))
        .toEqual({ installed: true, version: 'chromium-1234', code: 'installed' });
    });

    it('does not judge a browser whose required revision cannot be told, but says when there is none', () => {
      expect(parseChromiumInstall('/h/.cache/ms-playwright/chromium-1234/chrome-linux/chrome', null)).toMatchObject({ installed: false, code: 'check_failed' });
      expect(parseChromiumInstall('', null)).toMatchObject({ code: 'missing' });
    });

    it('finds the required revision although an older one sorts before it', async () => {
      const asked: string[] = [];
      const exec = async (command: string) => {
        asked.push(command);
        return { stdout: command.includes('chromium-1234') ? '/h/chromium-1234/chrome' : '/h/chromium-1000/chrome' };
      };
      expect(parseChromiumInstall(await probeChromium(exec, 'Linux', '1234'), '1234')).toMatchObject({ code: 'installed' });
      expect(asked).toHaveLength(1);
    });

    it('looks in both folder names on Windows, in PowerShell', () => {
      const script = findChromiumBinaryCommand('Windows_NT', '1234');
      expect(script).toContain("'chrome-win64', 'chrome-win'");
      expect(script).toContain("-like 'chromium-1234'");
    });

    it('returns not installed for empty output', () => {
      expect(parseChromiumInstall(''))
        .toEqual({ installed: false, detail: 'Chromium not installed (run Browser runtime install)', code: 'missing' });
    });

    it('returns not installed for non-matching output', () => {
      expect(parseChromiumInstall('some other output'))
        .toEqual({ installed: false, detail: 'Could not check the Chromium installation', code: 'check_failed' });
    });

    it('detects installed chromium from macOS path', () => {
      expect(parseChromiumInstall('/Users/user/Library/Caches/ms-playwright/chromium-1234/chrome-mac/Chromium.app/Contents/MacOS/Chromium\n'))
        .toEqual({ installed: true, version: 'chromium-1234', code: 'installed' });
    });

    it('detects installed chromium from macOS arm64 path', () => {
      expect(parseChromiumInstall('/Users/user/Library/Caches/ms-playwright/chromium-5678/chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium\n'))
        .toEqual({ installed: true, version: 'chromium-5678', code: 'installed' });
    });
  });
});
