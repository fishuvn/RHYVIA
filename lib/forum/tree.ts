export type ReplyTreeNode<T> = T & {
  children: Array<ReplyTreeNode<T>>;
};

export const MAX_REPLY_INDENT_DEPTH = 4;

/**
 * Builds a chronological, cycle-safe nested reply tree from a flat list of posts.
 * - Preserves chronological order (created_at ascending, stable input tie-breaker).
 * - Promotes orphaned parent_id references (deleted/hidden/missing parents) to top level.
 * - Detects and breaks self-links and multi-node cycles without infinite recursion or dropping posts.
 */
export function buildReplyTree<
  T extends { id: string; parent_id: string | null; created_at: string },
>(posts: readonly T[]): Array<ReplyTreeNode<T>> {
  if (posts.length === 0) {
    return [];
  }

  // Sort deterministically by created_at ascending, breaking ties by original order.
  const indexed = posts.map((post, index) => ({
    post,
    index,
    ts: Date.parse(post.created_at),
  }));

  indexed.sort((a, b) => {
    const aValid = Number.isFinite(a.ts);
    const bValid = Number.isFinite(b.ts);
    if (aValid && bValid && a.ts !== b.ts) {
      return a.ts - b.ts;
    }
    if (a.post.created_at !== b.post.created_at) {
      return a.post.created_at.localeCompare(b.post.created_at);
    }
    return a.index - b.index;
  });

  const nodesById = new Map<string, ReplyTreeNode<T>>();
  const orderedNodes: Array<ReplyTreeNode<T>> = [];

  for (const { post } of indexed) {
    // Guard against duplicate IDs defensively (keep first chronological occurrence).
    if (nodesById.has(post.id)) {
      continue;
    }
    const node: ReplyTreeNode<T> = {
      ...post,
      children: [],
    };
    nodesById.set(post.id, node);
    orderedNodes.push(node);
  }

  // Resolve cycle-safe effective parent for every node.
  const effectiveParent = new Map<string, string | null>();

  const createsCycle = (nodeId: string, candidateParentId: string): boolean => {
    const visited = new Set<string>([nodeId]);
    let cursor: string | null | undefined = candidateParentId;
    while (cursor) {
      if (visited.has(cursor)) {
        return true;
      }
      visited.add(cursor);
      cursor = effectiveParent.get(cursor) ?? null;
    }
    return false;
  };

  for (const node of orderedNodes) {
    const candidate = node.parent_id;
    if (
      !candidate ||
      candidate === node.id ||
      !nodesById.has(candidate) ||
      createsCycle(node.id, candidate)
    ) {
      effectiveParent.set(node.id, null);
    } else {
      effectiveParent.set(node.id, candidate);
    }
  }

  const roots: Array<ReplyTreeNode<T>> = [];

  for (const node of orderedNodes) {
    const parentId = effectiveParent.get(node.id);
    if (!parentId) {
      roots.push(node);
    } else {
      const parentNode = nodesById.get(parentId);
      if (parentNode) {
        parentNode.children.push(node);
      } else {
        roots.push(node);
      }
    }
  }

  return roots;
}
