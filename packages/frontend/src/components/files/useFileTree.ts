import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileEntry, FilesBackend } from './backend/FilesBackend';
export type { FileEntry } from './backend/FilesBackend';

export interface TreeNode extends FileEntry {
  children?: TreeNode[];
  loaded?: boolean;
  expanded?: boolean;
}

async function updateNodes(
  nodes: TreeNode[],
  targetPath: string,
  updater: (node: TreeNode) => Promise<TreeNode>,
): Promise<TreeNode[]> {
  const result: TreeNode[] = [];
  for (const node of nodes) {
    if (node.path === targetPath) {
      result.push(await updater(node));
    } else if (node.children) {
      result.push({ ...node, children: await updateNodes(node.children, targetPath, updater) });
    } else {
      result.push(node);
    }
  }
  return result;
}

export function useFileTree(backend: FilesBackend, rootPath: string) {
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const treeRef = useRef(tree);
  treeRef.current = tree;

  const loadDir = useCallback(async (dirPath: string): Promise<TreeNode[]> => {
    const entries = await backend.list(dirPath);
    return entries.map((e) => ({
      ...e,
      children: e.type === 'directory' ? [] : undefined,
      loaded: false,
      expanded: false,
    }));
  }, [backend]);

  const loadRoot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const nodes = await loadDir(rootPath);
      setTree(nodes);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Failed to load directory');
    }
    setLoading(false);
  }, [rootPath, loadDir]);

  useEffect(() => { loadRoot(); }, [loadRoot]);

  const toggleDir = useCallback(async (dirPath: string) => {
    try {
      const updated = await updateNodes(treeRef.current, dirPath, async (node) => {
      if (!node.loaded) {
        const children = await loadDir(node.path);
        return { ...node, expanded: true, loaded: true, children };
      }
      return { ...node, expanded: !node.expanded };
    });
      setTree(updated);
      setError(null);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Failed to load directory');
    }
  }, [loadDir]);

  const expandDir = useCallback(async (dirPath: string) => {
    try {
      const updated = await updateNodes(treeRef.current, dirPath, async (node) => {
      if (!node.loaded) {
        const children = await loadDir(node.path);
        return { ...node, expanded: true, loaded: true, children };
      }
      if (!node.expanded) return { ...node, expanded: true };
      return node;
    });
      setTree(updated);
      setError(null);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Failed to load directory');
    }
  }, [loadDir]);

  const refreshDir = useCallback(async (dirPath: string) => {
    try {
      const updated = await updateNodes(treeRef.current, dirPath, async (node) => {
      const children = await loadDir(node.path);
      return { ...node, loaded: true, children };
    });
      setTree(updated);
      setError(null);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Failed to load directory');
    }
  }, [loadDir]);

  /**
   * Lists these folders again without closing what is open below them. A folder that is not open yet, or not there yet, is
   * simply left alone: what is shown is what was read.
   */
  const syncDirs = useCallback(async (dirPaths: ReadonlySet<string>) => {
    const listings = new Map<string, TreeNode[]>();
    await Promise.all([...dirPaths].map(async (dirPath) => {
      try {
        listings.set(dirPath, await loadDir(dirPath));
      } catch (error) {
        if (dirPath === rootPath) setError(error instanceof Error ? error.message : 'Failed to load directory');
      }
    }));
    const merge = (previous: TreeNode[], fresh: TreeNode[]): TreeNode[] => fresh.map((node) => {
      const old = previous.find((item) => item.path === node.path && item.type === node.type);
      return old ? { ...node, children: old.children, loaded: old.loaded, expanded: old.expanded } : node;
    });
    const apply = (nodes: TreeNode[]): TreeNode[] => nodes.map((node) => {
      if (!node.children) return node;
      const fresh = node.loaded ? listings.get(node.path) : undefined;
      return { ...node, children: apply(fresh ? merge(node.children, fresh) : node.children) };
    });
    // Applied to the tree as it is then, so that a folder opened while this was listing is updated too.
    setTree((current) => {
      const root = listings.get(rootPath);
      return apply(root ? merge(current, root) : current);
    });
  }, [rootPath, loadDir]);

  const getSiblingNames = useCallback((parentPath: string): string[] => {
    const currentTree = treeRef.current;
    const findChildren = (nodes: TreeNode[]): string[] => {
      for (const node of nodes) {
        if (node.path === parentPath && node.children) {
          return node.children.map((c) => c.name);
        }
        if (node.children) {
          const found = findChildren(node.children);
          if (found.length > 0) return found;
        }
      }
      return [];
    };
    if (parentPath === rootPath) return currentTree.map((n) => n.name);
    return findChildren(currentTree);
  }, [rootPath]);

  return { tree, loading, error, loadRoot, toggleDir, expandDir, refreshDir, syncDirs, getSiblingNames };
}
