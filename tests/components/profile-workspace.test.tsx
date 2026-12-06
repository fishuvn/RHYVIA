import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ProfileWorkspace } from '@/components/profile/ProfileWorkspace';

const mockPush = vi.fn();
const mockRefresh = vi.fn();
const mockExportAccountData = vi.fn();
const mockDeleteAccount = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh, push: mockPush }),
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

vi.mock('@/lib/account/client', () => ({
  exportAccountDataFromBrowser: (...args: unknown[]) => mockExportAccountData(...args),
  deleteAccountFromBrowser: (...args: unknown[]) => mockDeleteAccount(...args),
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

function renderWorkspace(overrides?: {
  profile?: typeof BASE_PROFILE;
  initialTab?: string;
}) {
  return render(
    <ProfileWorkspace
      profile={overrides?.profile ?? BASE_PROFILE}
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
      initialTab={overrides?.initialTab}
    />
  );
}

describe('ProfileWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('switches cleanly across Info, Security, Linked Services, and Content Published tabs', () => {
    renderWorkspace();

    // Info tab default
    expect(screen.getByText(/Public Profile Information/i)).toBeInTheDocument();

    // Security tab exposes Password, Sessions, Export My Data, and Delete Account
    fireEvent.click(screen.getByRole('tab', { name: /Security/i }));
    expect(screen.getByRole('heading', { name: /Change Password/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sign out all devices/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export My Data/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delete Account/i })).toBeInTheDocument();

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

  it('runs Export My Data for active and banned users, guards duplicate clicks, and surfaces truncation notices', async () => {
    let resolveExport!: (val: unknown) => void;
    mockExportAccountData.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveExport = resolve;
        })
    );

    renderWorkspace({
      profile: { ...BASE_PROFILE, is_banned: true },
      initialTab: 'security',
    });

    const exportBtn = screen.getByRole('button', { name: /Export My Data/i });
    fireEvent.click(exportBtn);
    // Duplicate click while in-flight must be ignored
    fireEvent.click(exportBtn);
    expect(mockExportAccountData).toHaveBeenCalledTimes(1);
    expect(exportBtn).toBeDisabled();

    resolveExport({
      ok: true,
      filename: 'rhyvia-account-export-user-1.json',
      payload: { schemaVersion: '2026-12-01.v1', exportedAt: '2026-12-05T00:00:00Z', user: { id: 'user-1', email: 'player@example.com' }, data: { truncatedTables: ['forumPosts'] } },
      rawJson: '{}',
      truncatedTables: ['forumPosts'],
    });

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/forumPosts/i);
    });
  });

  it('requires exact DELETE confirmation, surfaces errors, and redirects after successful permanent deletion', async () => {
    mockDeleteAccount
      .mockResolvedValueOnce({
        ok: false,
        code: 'PARTIAL_STORAGE_CLEANUP',
        message: 'Some uploaded media could not be removed yet.',
        status: 502,
        retryable: true,
      })
      .mockResolvedValueOnce({
        ok: true,
        idempotent: false,
        storageRemoved: { venueMedia: 0, reportMedia: 0 },
      });

    renderWorkspace({ initialTab: 'security' });

    fireEvent.click(screen.getByRole('button', { name: /^Delete Account$/i }));
    const confirmInput = screen.getByLabelText(/confirm permanent deletion/i);
    const submitBtn = screen.getByRole('button', { name: /Confirm Permanent Deletion/i });

    expect(submitBtn).toBeDisabled();
    fireEvent.change(confirmInput, { target: { value: 'delete' } });
    expect(submitBtn).toBeDisabled();

    fireEvent.change(confirmInput, { target: { value: 'DELETE' } });
    expect(submitBtn).not.toBeDisabled();

    // First attempt returns retryable 502 error
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/safely retry/i);
    });
    expect(mockPush).not.toHaveBeenCalled();

    // Retry succeeds and redirects out of Profile to maintenance-exempt /account/delete?deleted=1
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(mockDeleteAccount).toHaveBeenCalledTimes(2);
      expect(mockPush).toHaveBeenCalledWith('/account/delete?deleted=1');
      expect(mockRefresh).toHaveBeenCalled();
    });
    // Remains locked while redirecting so duplicate submits cannot fire post-success
    expect(submitBtn).toBeDisabled();
  });

  it('prevents duplicate deletion clicks, disables cross-action export during delete, handles non-retryable 409 sole-admin errors, and resets on Cancel', async () => {
    let resolveDelete!: (val: unknown) => void;
    mockDeleteAccount.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDelete = resolve;
        })
    );

    renderWorkspace({
      profile: { ...BASE_PROFILE, is_banned: true },
      initialTab: 'security',
    });

    fireEvent.click(screen.getByRole('button', { name: /^Delete Account$/i }));
    const confirmInput = screen.getByLabelText(/confirm permanent deletion/i);
    fireEvent.change(confirmInput, { target: { value: 'DELETE' } });
    const submitBtn = screen.getByRole('button', { name: /Confirm Permanent Deletion/i });
    const exportBtn = screen.getByRole('button', { name: /Export My Data/i });

    // Submit twice while in-flight -> single API call + Export button disabled
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    expect(mockDeleteAccount).toHaveBeenCalledTimes(1);
    expect(exportBtn).toBeDisabled();

    resolveDelete({
      ok: false,
      code: 'SOLE_ADMIN_BLOCKED',
      message: 'Assign another active admin before deleting the sole admin account.',
      status: 409,
      retryable: false,
    });

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent(/Assign another active admin/i);
      expect(alert.textContent).not.toMatch(/safely retry/i);
    });

    // Cancel closes confirmation form and clears state
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    expect(screen.queryByLabelText(/confirm permanent deletion/i)).not.toBeInTheDocument();
  });

  it('surfaces export errors as alert role and triggers Blob download on success', async () => {
    mockExportAccountData
      .mockResolvedValueOnce({
        ok: false,
        code: 'EXPORT_FAILED',
        message: 'Account data export could not be completed. Please retry.',
        status: 500,
      })
      .mockResolvedValueOnce({
        ok: true,
        filename: 'rhyvia-account-export-user-1.json',
        payload: {
          schemaVersion: '2026-12-01.v1',
          exportedAt: '2026-12-05T00:00:00Z',
          user: { id: 'user-1', email: 'player@example.com' },
          data: { truncatedTables: [] },
        },
        rawJson: '{"ok":true}',
        truncatedTables: [],
      });

    const createObjectURLSpy = vi.fn().mockReturnValue('blob:mock-export');
    const revokeObjectURLSpy = vi.fn();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURLSpy });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURLSpy });

    try {
      renderWorkspace({ initialTab: 'security' });
      const exportBtn = screen.getByRole('button', { name: /Export My Data/i });

      fireEvent.click(exportBtn);
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent(/could not be completed/i);
      });

      fireEvent.click(exportBtn);
      await waitFor(() => {
        expect(screen.getByRole('status')).toHaveTextContent(/Downloaded rhyvia-account-export-user-1.json/i);
      });
      expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: origCreate });
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: origRevoke });
    }
  });
});
