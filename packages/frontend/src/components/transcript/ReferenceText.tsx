import { Fragment } from 'react';
import { referenceSpans } from '@azito/shared';
import { useConversationDirectory } from '../../hooks/useConversationDirectory';
import { ReferenceToken } from './ReferenceToken';

/** A person's message with each reference drawn as what it names. */
export function ReferenceText({ text }: { text: string }) {
  const directory = useConversationDirectory();
  const spans = directory ? referenceSpans(text) : [];
  if (!directory || spans.length === 0) return <>{text}</>;
  return (
    <>
      {spans.map((span, i) => (
        <Fragment key={span.start}>
          {text.slice(i === 0 ? 0 : spans[i - 1].end, span.start)}
          <ReferenceToken number={span.number} directory={directory} />
        </Fragment>
      ))}
      {text.slice(spans[spans.length - 1].end)}
    </>
  );
}
