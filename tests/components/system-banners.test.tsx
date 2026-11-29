import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SystemBanners } from '@/components/layout/SystemBanners';

describe('SystemBanners', () => {
  it('renders nothing when Supabase is configured and user is active', () => {
    const { container } = render(<SystemBanners supabaseConfigured={true} isBanned={false} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders Account Suspended banner for banned users', () => {
    render(<SystemBanners supabaseConfigured={true} isBanned={true} />);
    expect(screen.getByRole('status')).toHaveTextContent(/account suspended/i);
  });

  it('renders setup banner when Supabase env is not configured', () => {
    render(<SystemBanners supabaseConfigured={false} isBanned={false} />);
    expect(screen.getByRole('status')).toHaveTextContent(/NEXT_PUBLIC_SUPABASE_URL/i);
  });
});
