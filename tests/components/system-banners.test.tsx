import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SystemBanners } from '@/components/layout/SystemBanners';
import { DEFAULT_MAINTENANCE_MESSAGE } from '@/lib/maintenance/status';

describe('SystemBanners', () => {
  it('renders nothing when Supabase is configured, user is active, and maintenance is disabled', () => {
    const { container } = render(<SystemBanners supabaseConfigured={true} isBanned={false} />);
    expect(container.firstChild).toBeNull();

    const { container: disabledContainer } = render(
      <SystemBanners
        supabaseConfigured={true}
        isBanned={false}
        maintenance={{ active: false, message: null }}
      />
    );
    expect(disabledContainer.firstChild).toBeNull();
  });

  it('renders Account Suspended banner for banned users', () => {
    render(<SystemBanners supabaseConfigured={true} isBanned={true} />);
    expect(screen.getByRole('status')).toHaveTextContent(/account suspended/i);
  });

  it('renders setup banner when Supabase env is not configured', () => {
    render(<SystemBanners supabaseConfigured={false} isBanned={false} />);
    expect(screen.getByRole('status')).toHaveTextContent(/NEXT_PUBLIC_SUPABASE_URL/i);
  });

  it('renders Maintenance Mode banner with custom message or default copy when active', () => {
    const { rerender } = render(
      <SystemBanners
        supabaseConfigured={true}
        isBanned={false}
        maintenance={{ active: true, message: 'Database upgrade in progress.' }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/maintenance mode/i);
    expect(screen.getByRole('status')).toHaveTextContent('Database upgrade in progress.');

    rerender(
      <SystemBanners
        supabaseConfigured={true}
        isBanned={false}
        maintenance={{ active: true, message: null }}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(DEFAULT_MAINTENANCE_MESSAGE);
  });

  it('stacks maintenance banner cleanly alongside Account Suspended banner', () => {
    render(
      <SystemBanners
        supabaseConfigured={true}
        isBanned={true}
        maintenance={{ active: true, message: 'Service maintenance.' }}
      />
    );
    const statuses = screen.getAllByRole('status');
    expect(statuses).toHaveLength(2);
    expect(statuses[0]).toHaveTextContent(/maintenance mode/i);
    expect(statuses[1]).toHaveTextContent(/account suspended/i);
  });
});
