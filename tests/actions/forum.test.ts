import { describe, it, expect } from 'vitest';
import { buildReplyTree } from '@/lib/forum/tree';
import { computeThreadPermissions } from '@/lib/data/forum';
import { checkWritePermission } from '@/lib/errors';

interface MockPost {
  id: string;
  parent_id: string | null;
  created_at: string;
  body: string;
}

describe('buildReplyTree', () => {
  it('nests replies under parent_id and preserves chronological order at every level', () => {
    const posts: MockPost[] = [
      { id: 'p3', parent_id: 'p1', created_at: '2026-11-29T10:03:00Z', body: 'Second child of p1' },
      { id: 'p4', parent_id: 'p2', created_at: '2026-11-29T10:04:00Z', body: 'Grandchild under p2' },
      { id: 'p1', parent_id: null, created_at: '2026-11-29T10:01:00Z', body: 'Root 1' },
      { id: 'p2', parent_id: 'p1', created_at: '2026-11-29T10:02:00Z', body: 'First child of p1' },
      { id: 'p5', parent_id: null, created_at: '2026-11-29T10:05:00Z', body: 'Root 2' },
    ];

    const tree = buildReplyTree(posts);
    expect(tree.map((n) => n.id)).toEqual(['p1', 'p5']);
    expect(tree[0].children.map((n) => n.id)).toEqual(['p2', 'p3']);
    expect(tree[0].children[0].children.map((n) => n.id)).toEqual(['p4']);
  });

  it('promotes orphaned parent_id posts to top level without losing their descendants', () => {
    const posts: MockPost[] = [
      { id: 'orphan', parent_id: 'missing-hidden-parent', created_at: '2026-11-29T10:01:00Z', body: 'Orphaned reply' },
      { id: 'child', parent_id: 'orphan', created_at: '2026-11-29T10:02:00Z', body: 'Reply to orphan' },
    ];

    const tree = buildReplyTree(posts);
    expect(tree.map((n) => n.id)).toEqual(['orphan']);
    expect(tree[0].children.map((n) => n.id)).toEqual(['child']);
  });

  it('breaks self-references and multi-node cycles safely without infinite recursion or dropping posts', () => {
    const cyclicPosts: MockPost[] = [
      { id: 'self', parent_id: 'self', created_at: '2026-11-29T10:00:00Z', body: 'Self-linked' },
      { id: 'a', parent_id: 'c', created_at: '2026-11-29T10:01:00Z', body: 'Node A' },
      { id: 'b', parent_id: 'a', created_at: '2026-11-29T10:02:00Z', body: 'Node B' },
      { id: 'c', parent_id: 'b', created_at: '2026-11-29T10:03:00Z', body: 'Node C' },
      { id: 'd', parent_id: 'a', created_at: '2026-11-29T10:04:00Z', body: 'Leaf off A' },
    ];

    const tree = buildReplyTree(cyclicPosts);

    const collectedIds: string[] = [];
    const visit = (nodes: typeof tree, depth = 0) => {
      expect(depth).toBeLessThan(10);
      for (const node of nodes) {
        collectedIds.push(node.id);
        visit(node.children, depth + 1);
      }
    };
    visit(tree);

    expect(collectedIds.sort()).toEqual(['a', 'b', 'c', 'd', 'self']);
  });
});

describe('forum write permissions & moderation guards', () => {
  it('rejects unauthenticated and banned users via checkWritePermission', () => {
    const unauth = checkWritePermission(null);
    expect(unauth.ok).toBe(false);
    if (!unauth.ok) {
      expect(unauth.code).toBe('UNAUTHENTICATED');
    }

    const bannedUser = checkWritePermission({ id: 'u1', role: 'user', is_banned: true });
    expect(bannedUser.ok).toBe(false);
    if (!bannedUser.ok) {
      expect(bannedUser.code).toBe('SUSPENDED');
    }

    const bannedMod = checkWritePermission(
      { id: 'm1', role: 'moderator', is_banned: true },
      'moderator'
    );
    expect(bannedMod.ok).toBe(false);
    if (!bannedMod.ok) {
      expect(bannedMod.code).toBe('SUSPENDED');
    }
  });

  it('rejects non-moderators on moderator actions and allows active moderators/admins', () => {
    const standardOnMod = checkWritePermission(
      { id: 'u1', role: 'user', is_banned: false },
      'moderator'
    );
    expect(standardOnMod.ok).toBe(false);
    if (!standardOnMod.ok) {
      expect(standardOnMod.code).toBe('FORBIDDEN');
    }

    const modOnMod = checkWritePermission(
      { id: 'm1', role: 'moderator', is_banned: false },
      'moderator'
    );
    expect(modOnMod.ok).toBe(true);

    const adminOnMod = checkWritePermission(
      { id: 'a1', role: 'admin', is_banned: false },
      'moderator'
    );
    expect(adminOnMod.ok).toBe(true);
  });

  it('computes thread permissions accurately for guests, banned users, locked threads, and mods', () => {
    expect(
      computeThreadPermissions({ is_locked: false, is_hidden: false }, null)
    ).toEqual({
      canReply: false,
      canVote: false,
      canFlag: false,
      canModerate: false,
      replyDisabledReason: 'unauthenticated',
    });

    expect(
      computeThreadPermissions(
        { is_locked: false, is_hidden: false },
        { id: 'u1', role: 'user', is_banned: true }
      )
    ).toEqual({
      canReply: false,
      canVote: false,
      canFlag: false,
      canModerate: false,
      replyDisabledReason: 'suspended',
    });

    expect(
      computeThreadPermissions(
        { is_locked: true, is_hidden: false },
        { id: 'u1', role: 'user', is_banned: false }
      )
    ).toEqual({
      canReply: false,
      canVote: true,
      canFlag: true,
      canModerate: false,
      replyDisabledReason: 'locked',
    });

    expect(
      computeThreadPermissions(
        { is_locked: false, is_hidden: false },
        { id: 'm1', role: 'moderator', is_banned: false }
      )
    ).toEqual({
      canReply: true,
      canVote: true,
      canFlag: true,
      canModerate: true,
      replyDisabledReason: null,
    });
  });
});
