// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import '../../i18n';
import ExecutionApprovalContent from './ExecutionApprovalContent';

afterEach(cleanup);

it('takes CR LF for a line end and marks what cannot be seen', () => {
  const view = render(
    <ExecutionApprovalContent data={{
      title: 'Imported', description: 'one\r\ntwo\u202e', secretNames: [], allowDegradedReason: null,
      pendingFollowUpPreview: null, pendingFollowUpPhases: null,
      execution: {
        unitId: null, unitName: null, serverName: null, workingDirectory: null, branches: { base: null, target: 'main', work: 'task' },
        phases: [], repository: null, isolationIntent: false,
      },
    }}
    />,
  );
  expect([...view.container.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['U+202E']);
});
