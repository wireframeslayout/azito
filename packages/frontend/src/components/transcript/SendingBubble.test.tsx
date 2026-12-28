// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SendingBubble from './SendingBubble';

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const path = '/h/.azito/attachments/g2-s1/1700000000000_0123abcd_notes.zip';

describe('a message not in the record yet', () => {
  it('shows what is attached as the record will, not as a path', () => {
    render(<SendingBubble message={{ key: 'k', text: `see ${path}` }} />);
    expect(screen.getByText('see')).toBeInTheDocument();
    expect(screen.getByText('notes.zip')).toBeInTheDocument();
    expect(screen.queryByText(path, { exact: false })).toBeNull();
  });
});
