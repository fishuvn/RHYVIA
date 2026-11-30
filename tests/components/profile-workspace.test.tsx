import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ProfileWorkspace } from '@/components/profile/ProfileWorkspace';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('@/actions/auth', () => ({
  signOutAction: vi.fn(),
}));

vi.mock('@/actions/profile', () => ({
  updateProfileAction: vi.fn(),
  updatePasswordAction: vi.fn(),
  signOutAllSessionsAction: vi.fn(),
  linkOAuthIdentityAction: vi.fn(),
  unlinkIdentityAction: vi.fn(),
}));

const BASE_PROFILE = {
  id: 'user-1',
  username: 'rhythm_hero',
  display_name: 'Rhythm Hero',
  avatar_url: null,
  bio: 'maimai & SDVX',
  home_country: 'VN',
  role: 'user' as const,
  is_banned: false,
  created_at: '2026-11-29T00:00:00Z',
};

describe('ProfileWorkspace', () => {
  it('switches cleanly across Info, Security, Linked Services, and Content Published tabs', () => {
    render(
      <ProfileWorkspace
        profile={BASE_PROFILE}
        email="player@example.com"
        emailConfirmedAt="2026-11-29T01:00:00Z"
        lastSignInAt="2026-11-30T00:00:00Z"
        identities={[{ id: 'id-email', provider: 'email', label: 'player@example.com', createdAt: null }]}
        changeRequests={[]}
        reports={[
          {
            id: 'rep-1',
            title: 'P1 button 4 stuck',
            category: 'hardware_issue',
            severity: 'high',
            status: 'open',
            created_at: '2026-11-30T00:00:00Z',
            venue_slug: 'round1-shinjuku',
            venue_name: 'Round1 Shinjuku',
          },
        ]}
        threads={[]}
        replies={[]}
      />
    );

    // Info tab default
    expect(screen.getByText(/Public Profile Information/i)).toBeInTheDocument();

    // Security tab
    fireEvent.click(screen.getByRole('tab', { name: /Security/i }));
    expect(screen.getByRole('heading', { name: /Change Password/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sign out all devices/i })).toBeInTheDocument();

    // Linked Services tab — sole identity shows lockout protection note & connect buttons
    fireEvent.click(screen.getByRole('tab', { name: /Linked Services/i }));
    expect(screen.getByRole('button', { name: /Connect Discord/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Connect Google/i })).toBeInTheDocument();
    expect(screen.getByText(/At least one sign-in method must stay connected/i)).toBeInTheDocument();

    // Content Published tab
    fireEvent.click(screen.getByRole('tab', { name: /Content Published/i }));
    expect(screen.getByText('P1 button 4 stuck')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Round1 Shinjuku' })).toHaveAttribute(
      'href',
      '/venues/round1-shinjuku'
    );
  });
});
