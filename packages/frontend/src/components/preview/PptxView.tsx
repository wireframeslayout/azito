import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { preparePptx } from './preparePptx';
import { Button } from '../ui';
import { ViewerLoading, ViewerUnavailable } from './ViewerStates';

interface Props { bytes: Uint8Array }
export function PptxView({ bytes }: Props) {
  const { t } = useTranslation('files');
  const [result, setResult] = useState<{ slides: string[]; truncated: boolean } | null>(null);
  const [error, setError] = useState<'large' | 'invalid' | null>(null);
  const [slide, setSlide] = useState(0);
  useEffect(() => {
    let active = true;
    setResult(null); setError(null); setSlide(0);
    void (async () => {
      const prepared = await preparePptx(bytes.slice().buffer);
      const [{ pptxToHtml }, { default: DOMPurify }] = await Promise.all([import('@jvmr/pptx-to-html'), import('dompurify')]);
      const slides = await pptxToHtml(prepared.data);
      return { slides: slides.map((html) => DOMPurify.sanitize(html, { FORBID_TAGS: ['script', 'iframe', 'object', 'embed'], FORBID_ATTR: ['href', 'xlink:href'] })), truncated: prepared.truncated };
    })().then((value) => { if (active) setResult(value); }).catch((reason: unknown) => { if (active) setError(reason instanceof Error && /limit|too many entries/i.test(reason.message) ? 'large' : 'invalid'); });
    return () => { active = false; };
  }, [bytes]);
  if (error) return <ViewerUnavailable title={t(error === 'large' ? 'office.tooLarge' : 'preview.loadError')} description={t('office.pptxLimit')} />;
  if (!result) return <ViewerLoading />;
  if (!result.slides.length) return <ViewerUnavailable title={t('office.empty')} />;
  const html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src 'none'; base-uri 'none'; form-action 'none'"></head><body>${result.slides[slide]}</body></html>`;
  return <>
    <p className="viewer-note">{t('office.pptxLimit')}</p>
    {result.truncated && <p role="status" className="viewer-note">{t('office.slidesTruncated')}</p>}
    <iframe title={`${t('office.slide')} ${slide + 1}`} sandbox="" srcDoc={html} className="viewer-frame" />
    <nav className="viewer-pager" aria-label={t('office.pages')}>
      <Button size="sm" variant="ghost" disabled={slide === 0} onClick={() => setSlide(slide - 1)}>{t('office.previous')}</Button>
      <span>{slide + 1} / {result.slides.length}</span>
      <Button size="sm" variant="ghost" disabled={slide + 1 >= result.slides.length} onClick={() => setSlide(slide + 1)}>{t('office.next')}</Button>
    </nav>
  </>;
}
