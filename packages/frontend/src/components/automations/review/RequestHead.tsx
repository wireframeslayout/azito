import { useTranslation } from 'react-i18next';
import { VisibleText } from '../../ui';
import TextFold from './TextFold';

const HEAD_LINES = 3;
/** A line can be as long as the whole: the head is cut by characters too. */
const HEAD_CHARS = 300;

/** The beginning of the request, as it is written, with the whole of it behind. */
export default function RequestHead({ request }: { request: string }) {
  const { t } = useTranslation('automations');
  const head = request.split('\n').slice(0, HEAD_LINES).join('\n').slice(0, HEAD_CHARS);
  return (
    <>
      <p className="automation-request-head"><VisibleText text={head} />{head.length < request.length && '…'}</p>
      {head.length < request.length && <TextFold title={t('review.wholeRequest')} text={request} />}
    </>
  );
}
