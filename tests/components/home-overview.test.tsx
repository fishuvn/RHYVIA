import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LiveCommunityOverview } from '@/components/home/LiveCommunityOverview';

describe('LiveCommunityOverview', () => {
  it('renders honest empty-state CTAs when fresh database has zero venues and threads', () => {
    render(
      <LiveCommunityOverview
        venueCount={0}
        songCount={0}
        recentThreads={[]}
        recentReports={[]}
      />
    );
    expect(screen.getByRole('link', { name: /add the first arcade/i })).toHaveAttribute(
      'href',
      '/venues/new'
    );
    expect(screen.getByRole('link', { name: /start a discussion/i })).toHaveAttribute(
      'href',
      '/forum'
    );
    expect(screen.queryByText(/60\+|1,000\+|thousands of arcades/i)).toBeNull();
  });
});
