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
  /** Why the folder itself could not be listed; kept until it can be. */
  const [rootError, setRootError] = useState<string | null>(null);
  const treeRef = useRef(tree);
  treeRef.current = tree;
  // What is listed for one server and root must never be put into the tree of another: the component stays when they change,
  // and a listing (or an upload that finishes) can answer after that.
  const scope = `${backend.source}\n${rootPath}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const isStale = useCallback(() => scopeRef.current !== scope, [scope]);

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
    if (isStale()) return;
    setLoading(true);
    setError(null);
    try {
      const nodes = await loadDir(rootPath);
      if (isStale()) return;
      setTree(nodes);
      setRootError(null);
    } catch (error) {
      if (isStale()) return;
      const reason = error instanceof Error ? error.message : 'Failed to load directory';
      setError(reason);
      setRootError(reason);
    }
    setLoading(false);
  }, [rootPath, loadDir, isStale]);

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
      if (isStale()) return;
      treeRef.current = updated;
      setTree(updated);
      setError(null);
    } catch (error) {
      if (isStale()) return;
      setError(error instanceof Error ? error.message : 'Failed to load directory');
    }
  }, [loadDir, isStale]);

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
      if (isStale()) return;
      treeRef.current = updated;
      setTree(updated);
      setError(null);
    } catch (error) {
      if (isStale()) return;
      setError(error instanceof Error ? error.message : 'Failed to load directory');
    }
  }, [loadDir, isStale]);

  const refreshDir = useCallback(async (dirPath: string) => {
    try {
      const updated = await updateNodes(treeRef.current, dirPath, async (node) => {
      const children = await loadDir(node.path);
      return { ...node, loaded: true, children };
    });
      if (isStale()) return;
      treeRef.current = updated;
      setTree(updated);
      setError(null);
    } catch (error) {
      if (isStale()) return;
      setError(error instanceof Error ? error.message : 'Failed to load directory');
    }
  }, [loadDir, isStale]);

  /**
   * Lists these folders again without closing what is open below them. Only the root and folders that have been read are
   * listed: what is shown is what was read.
   */
  const syncDirs = useCallback(async (dirPaths: ReadonlySet<string>) => {
    if (isStale()) return;
    const read = new Set<string>(dirPaths.has(rootPath) ? [rootPath] : []);
    const collect = (nodes: TreeNode[]) => nodes.forEach((node) => {
      if (node.loaded && dirPaths.has(node.path)) read.add(node.path);
      if (node.children) collect(node.children);
    });
    collect(treeRef.current);
    const listings = new Map<string, TreeNode[]>();
    await Promise.all([...read].map(async (dirPath) => {
      try {
        listings.set(dirPath, await loadDir(dirPath));
      } catch (error) {
        if (dirPath !== rootPath || isStale()) return;
        const reason = error instanceof Error ? error.message : 'Failed to load directory';
        setError(reason);
        setRootError(reason);
      }
    }));
    if (isStale()) return;
    if (listings.has(rootPath)) {
      setError(null);
      setRootError(null);
    }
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
  }, [rootPath, loadDir, isStale]);

  /** Lists again every folder that has been read. */
  const syncRead = useCallback(() => {
    const read = new Set([rootPath]);
    const collect = (nodes: TreeNode[]) => nodes.forEach((node) => {
      if (node.loaded) read.add(node.path);
      if (node.children) collect(node.children);
    });
    collect(treeRef.current);
    return syncDirs(read);
  }, [rootPath, syncDirs]);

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

  return { tree, loading, error, rootError, loadRoot, toggleDir, expandDir, refreshDir, syncDirs, syncRead, getSiblingNames };
}
