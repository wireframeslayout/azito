import { useTranslation } from 'react-i18next';
import { useToast } from '../../hooks/useToast';
import { Icon } from '../ui/Icon';
import { NavigableBreadcrumb, type NavigableBreadcrumbProps } from './NavigableBreadcrumb';

interface PathDisplayProps {
  path: string;
  onNavigate?: undefined;
  separator?: string;
}

type PathBreadcrumbProps = PathDisplayProps | NavigableBreadcrumbProps;

/** A path as steps: with `onNavigate` every step is a button, without it the path is only shown and can be copied. */
export function PathBreadcrumb(props: PathBreadcrumbProps) {
  return props.onNavigate ? <NavigableBreadcrumb {...props} /> : <CopyablePath {...props} />;
}

function CopyablePath({ path, separator = '/' }: PathDisplayProps) {
  const { t } = useTranslation('files');
  const { showToast } = useToast();

  const handleCopy = () => {
    navigator.clipboard.writeText(path).then(() => {
      showToast(t('rootSwitcher.pathCopied'));
    });
  };

  const parts = path.split(separator === '\\' ? /[\\/]+/ : /\/+/).filter(Boolean);
  if (separator === '\\' && path.startsWith('\\\\')) parts.unshift('\\\\');
  else if (path.startsWith(separator)) parts.unshift(separator);

  return (
    <div
      className="literal-text"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 4,
        padding: '4px 12px',
        fontSize: 'var(--font-xs)',
        color: 'var(--text-dim)',
        flexShrink: 0,
        minWidth: 0,
      }}
    >
      <div
        style={{
          flex: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          direction: 'rtl',
          textAlign: 'left',
        }}
      >
        <span className="sr-only">{path}</span>
        <bdi aria-hidden="true">{parts.map((part, index) => <span key={index}>{index > 0 && <span style={{ margin: '0 var(--space-1)' }}>›</span>}{part}</span>)}</bdi>
      </div>
      <button
        type="button"
        onClick={handleCopy}
        title={t('rootSwitcher.copyPath')}
        aria-label={t('rootSwitcher.copyPath')}
        className="icon-btn"
        style={{
          border: 'none',
          color: 'var(--text-dim)',
          cursor: 'pointer',
          padding: '2px 4px',
          flexShrink: 0,
          opacity: 0.6,
        }}
        onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; }}
        onMouseLeave={(e) => { e.currentTarget.style.opacity = '0.6'; }}
      >
        <Icon name="clipboard" size={14} />
      </button>
    </div>
  );
}
