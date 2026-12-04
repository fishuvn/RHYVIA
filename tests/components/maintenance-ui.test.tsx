import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MaintenanceNotice } from '@/components/layout/MaintenanceNotice';
import { DEFAULT_MAINTENANCE_MESSAGE } from '@/lib/maintenance/status';

const mockGetMaintenanceState = vi.fn();
const mockRedirect = vi.fn();

vi.mock('@/lib/maintenance/server', () => ({
  getMaintenanceState: () => mockGetMaintenanceState(),
}));

vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    mockRedirect(target);
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
}));

import MaintenancePage from '@/app/maintenance/page';

describe('MaintenanceNotice & MaintenancePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders accessible maintenance notice without nested <main> landmarks and with essential links', () => {
    const { container } = render(<MaintenanceNotice message={null} />);

    expect(container.querySelector('main')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /RHYVIA is currently under maintenance/i
    );
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      /Available during maintenance/i
    );
    expect(screen.getByText(DEFAULT_MAINTENANCE_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();

    const nav = screen.getByRole('navigation', { name: /Available during maintenance/i });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /privacy policy/i })).toHaveAttribute('href', '/privacy');
    expect(screen.getByRole('link', { name: /terms of service/i })).toHaveAttribute('href', '/terms');
    expect(screen.getByRole('link', { name: /account deletion/i })).toHaveAttribute(
      'href',
      '/account/delete'
    );
    expect(screen.getByRole('link', { name: /sign in/i })).toHaveAttribute('href', '/auth/login');
  });

  it('renders operator maintenance message safely as plain text without HTML injection', () => {
    const raw = '<script>alert("xss")</script> Database maintenance in progress.';
    const { container } = render(<MaintenanceNotice message={raw} />);

    expect(screen.getByRole('status')).toHaveTextContent(raw);
    expect(container.querySelector('script')).toBeNull();
  });

  it('renders MaintenanceNotice from MaintenancePage when active and redirects to / when inactive', async () => {
    mockGetMaintenanceState.mockResolvedValueOnce({
      active: true,
      message: 'Upgrading storage subsystem.',
    });
    const activeElement = await MaintenancePage();
    render(activeElement);
    expect(screen.getByRole('status')).toHaveTextContent('Upgrading storage subsystem.');
    expect(mockRedirect).not.toHaveBeenCalled();

    mockGetMaintenanceState.mockResolvedValueOnce({ active: false, message: null });
    await expect(MaintenancePage()).rejects.toThrow('NEXT_REDIRECT:/');
    expect(mockRedirect).toHaveBeenCalledWith('/');
  });
});
