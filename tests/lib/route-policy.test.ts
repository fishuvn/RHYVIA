import { describe, it, expect } from 'vitest';
import { evaluateRouteAccess } from '@/lib/auth/route-policy';

describe('evaluateRouteAccess', () => {
  it('allows guests on public discovery and read routes', () => {
    for (const path of ['/', '/map', '/venues/round1-shinjuku', '/songs', '/forum', '/forum/123', '/auth/login']) {
      expect(evaluateRouteAccess(path, null)).toEqual({ allow: true });
    }
  });

  it('redirects unauthenticated users from /venues/new, /profile, and /mod', () => {
    expect(evaluateRouteAccess('/venues/new', null)).toEqual({
      allow: false,
      redirectTo: '/auth/login?next=%2Fvenues%2Fnew',
      reason: 'unauthenticated',
    });
    expect(evaluateRouteAccess('/profile', null)).toEqual({
      allow: false,
      redirectTo: '/auth/login?next=%2Fprofile',
      reason: 'unauthenticated',
    });
    expect(evaluateRouteAccess('/mod', null, '?tab=songs')).toEqual({
      allow: false,
      redirectTo: '/auth/login?next=%2Fmod%3Ftab%3Dsongs',
      reason: 'unauthenticated',
    });
  });

  it('blocks banned users on /venues/new and /mod while allowing read-only routes and /profile view', () => {
    const banned = { authenticated: true, role: 'user' as const, isBanned: true };
    expect(evaluateRouteAccess('/map', banned)).toEqual({ allow: true });
    expect(evaluateRouteAccess('/songs', banned)).toEqual({ allow: true });
    expect(evaluateRouteAccess('/forum', banned)).toEqual({ allow: true });
    expect(evaluateRouteAccess('/profile', banned)).toEqual({ allow: true });
    expect(evaluateRouteAccess('/venues/new', banned)).toEqual({
      allow: false,
      redirectTo: '/map?notice=suspended',
      reason: 'banned',
    });
    expect(evaluateRouteAccess('/mod', { authenticated: true, role: 'moderator', isBanned: true })).toEqual({
      allow: false,
      redirectTo: '/map?notice=suspended',
      reason: 'banned',
    });
  });

  it('restricts /mod to non-banned moderators and admins', () => {
    expect(evaluateRouteAccess('/mod', { authenticated: true, role: 'user', isBanned: false })).toEqual({
      allow: false,
      redirectTo: '/map',
      reason: 'forbidden',
    });
    expect(evaluateRouteAccess('/mod', { authenticated: true, role: 'moderator', isBanned: false })).toEqual({
      allow: true,
    });
    expect(evaluateRouteAccess('/mod/reports', { authenticated: true, role: 'admin', isBanned: false })).toEqual({
      allow: true,
    });
  });
});
