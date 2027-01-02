import React from 'react';
import type { HostPathApi } from '@azito/shared';
import { parentOrRoot } from '../../lib/serverPath';
import { pressValue } from '../../hooks/usePressGuard';
import { Icon } from '../ui/Icon';
import type { TreeNode } from './useFileTree';
import type { PendingCreate, PendingRename } from './useFileCrud';
import { fileIconFor } from './fileIconFor';
import InlineNameInput from './InlineNameInput';
import { PendingUploadRows, UploadRowState } from './upload/TreeUploadRows';
import { uploadRowClass, type TreeUploadState } from './upload/treeUploadState';

interface CustomRowFileTreeProps {
  nodes: TreeNode[];
  /** Replaces the built-in row; the tree still walks expanded directories and passes the depth. */
  renderRow: (node: TreeNode, depth: number) => React.ReactNode;
}

interface DefaultFileTreeProps {
  nodes: TreeNode[];
  renderRow?: undefined;
  selectedPath: string | null;
  rootPath: string;
  pathApi: HostPathApi;
  pendingCreate: PendingCreate | null;
  pendingRename: PendingRename | null;
  onSelect: (node: TreeNode) => void;
  /** Rows take the focus and are pressed with Enter or Space; the menu key then opens a row's menu. */
  focusableRows?: boolean;
  /** Drop target, arrived and in-flight files of an upload. */
  upload?: TreeUploadState;
  onContextMenu: (node: TreeNode, e: React.MouseEvent) => void;
  onLongPress: (node: TreeNode, x: number, y: number) => void;
  onCommitCreate: (name: string) => void;
  onCancelCreate: () => void;
  onCommitRename: (newName: string) => void;
  onCancelRename: () => void;
  getSiblingNames: (parentPath: string) => string[];
  longPressHandlers: (onLongPress: (x: number, y: number) => void) => {
    onTouchStart: (e: React.TouchEvent) => void;
    onTouchEnd: (e: React.TouchEvent) => void;
    onTouchMove: (e: React.TouchEvent) => void;
  };
}


type FileTreeProps = DefaultFileTreeProps | CustomRowFileTreeProps;

export default function FileTree(props: FileTreeProps): React.ReactElement {
  if (props.renderRow) {
    const { renderRow } = props;
    const walk = (node: TreeNode, depth: number): React.ReactNode => (
      <React.Fragment key={node.path}>
        {renderRow(node, depth)}
        {node.type === 'directory' && node.expanded && node.children?.map((child) => walk(child, depth + 1))}
      </React.Fragment>
    );
    return <>{props.nodes.map((node) => walk(node, 0))}</>;
  }
  return <DefaultFileTree {...props} />;
}

function DefaultFileTree({
  nodes, selectedPath, rootPath, pathApi, pendingCreate, pendingRename,
  onSelect, onContextMenu, onLongPress,
  onCommitCreate, onCancelCreate, onCommitRename, onCancelRename,
  getSiblingNames, longPressHandlers, upload, focusableRows,
}: DefaultFileTreeProps) {
  const renderNode = (node: TreeNode, depth: number, parent: string): React.ReactElement => {
    const isDir = node.type === 'directory';
    const fileIcon = fileIconFor(node.name);
    const isSelected = node.path === selectedPath;
    const isRenaming = pendingRename?.path === node.path;
    const arriving = upload?.pending.get(node.path);
    const sending = arriving && !arriving.isDone ? arriving : null;

    if (isRenaming) {
      const parentPath = parentOrRoot(pathApi, node.path, rootPath);
      const siblings = getSiblingNames(parentPath).filter((n) => n !== node.name);
      return (
        <div key={node.path}>
          <InlineNameInput
            initialValue={node.name}
            kind={node.type}
            siblingNames={siblings}
            onCommit={onCommitRename}
            onCancel={onCancelRename}
            depth={depth}
          />
        </div>
      );
    }

    return (
      <div key={node.path}>
        <div
          data-press={pressValue('entry', node.path)}
          onClick={() => onSelect(node)}
          {...(focusableRows && {
            role: 'button',
            tabIndex: 0,
            'aria-expanded': isDir ? node.expanded === true : undefined,
            'aria-current': isSelected || undefined,
            onKeyDown: (event: React.KeyboardEvent) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              onSelect(node);
            },
          })}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onContextMenu(node, e); }}
          {...longPressHandlers((x, y) => onLongPress(node, x, y))}
          className={`row-hover${isSelected ? ' row-selected' : ''}${upload ? uploadRowClass(upload, pathApi, rootPath, node.path, isDir) : ''}`}
          data-drop-folder={isDir ? node.path : parent}
          data-drop-closed={isDir && !node.expanded}
          style={{
            padding: '3px 8px 3px ' + (8 + depth * 16) + 'px',
            fontSize: 'var(--font-md)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            color: isSelected ? 'var(--accent)' : 'var(--text)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            borderRadius: 'var(--radius-sm)',
            minHeight: 'var(--file-row-min-height, 26px)',
            WebkitUserSelect: 'none',
            userSelect: 'none',
          }}
        >
          <span style={{ width: 16, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, color: 'var(--text-dim)' }}>
            {isDir ? <Icon name="chevron-right" size={14} rotate={node.expanded ? 90 : 0} /> : null}
          </span>
          <span style={{ width: 18, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <Icon name={isDir ? (node.expanded ? 'folder-open' : 'files') : fileIcon.icon} size={14} style={{ color: isDir ? 'var(--accent)' : fileIcon.color }} />
          </span>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', fontFamily: 'var(--font-label)' }}>{node.name}</span>
          {sending ? <UploadRowState percent={sending.percent} /> : !isDir && node.size != null && (
            <span style={{ marginLeft: 'auto', fontSize: 'var(--font-2xs)', color: 'var(--text-dim)', flexShrink: 0 }}>
              {node.size < 1024 ? node.size + 'B' : Math.round(node.size / 1024) + 'KB'}
            </span>
          )}
        </div>
        {isDir && node.expanded && (
          <>
            {pendingCreate?.parentPath === node.path && (
              <InlineNameInput
                initialValue=""
                kind={pendingCreate.type}
                siblingNames={getSiblingNames(node.path)}
                onCommit={onCommitCreate}
                onCancel={onCancelCreate}
                depth={depth + 1}
              />
            )}
            {node.children?.map((child) => renderNode(child, depth + 1, node.path))}
            {upload && <PendingUploadRows pending={upload.pending} folder={node.path} existing={node.children} depth={depth + 1} />}
          </>
        )}
      </div>
    );
  };

  return (
    <>
      {pendingCreate?.parentPath === rootPath && (
        <InlineNameInput
          initialValue=""
          kind={pendingCreate.type}
          siblingNames={getSiblingNames(rootPath)}
          onCommit={onCommitCreate}
          onCancel={onCancelCreate}
          depth={0}
        />
      )}
      {nodes.map((node) => renderNode(node, 0, rootPath))}
      {upload && <PendingUploadRows pending={upload.pending} folder={rootPath} existing={nodes} depth={0} />}
    </>
  );
}
