import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VenueDetailClient } from '@/components/venues/VenueDetailClient';
import { NewVenueForm } from '@/components/venues/NewVenueForm';
import type { VenueDetailBundle } from '@/lib/data/venue-detail';

const mockUploadMedia = vi.fn();
const mockDeleteMedia = vi.fn();
const mockSubmitReport = vi.fn();
const mockSubmitNewVenue = vi.fn();

vi.mock('@/lib/media/client', () => ({
  uploadMediaWithM8Lifecycle: (...args: unknown[]) => mockUploadMedia(...args),
  deleteMediaWithM8Lifecycle: (...args: unknown[]) => mockDeleteMedia(...args),
}));

vi.mock('@/actions/reports', () => ({
  confirmCabinetWorkingAction: vi.fn(),
  resolveOwnProblemReportAction: vi.fn(),
  submitProblemReportAction: (...args: unknown[]) => mockSubmitReport(...args),
}));

vi.mock('@/actions/venue-changes', () => ({
  submitCabinetChangeRequestAction: vi.fn(),
  submitVenueUpdateRequestAction: vi.fn(),
  submitNewVenueRequestAction: (...args: unknown[]) => mockSubmitNewVenue(...args),
}));

vi.mock('@/components/map/PinPicker', () => ({
  PinPicker: () => <div data-testid="pin-picker" />,
}));

vi.mock('@/components/security/TurnstileWidget', () => ({
  TurnstileWidget: () => <div data-testid="turnstile-widget" />,
}));

vi.mock('@/components/venues/VenuePhotoGallery', () => ({
  VenuePhotoGallery: () => <div data-testid="venue-photo-gallery" />,
}));

const BASE_BUNDLE: VenueDetailBundle = {
  venue: {
    id: '22222222-2222-4222-8222-222222222222',
    slug: 'round1-shibuya',
    name: 'Round1 Shibuya',
    address: '1-12-10 Udagawacho',
    city: 'Tokyo',
    region: 'Tokyo',
    country_code: 'JP',
    lat: 35.6619,
    lng: 139.6987,
    hours_text: 'Daily 10:00-23:30',
    website_url: null,
    notes: null,
    status: 'active',
    is_verified: true,
    verified_at: '2026-11-01T00:00:00Z',
    verified_by: null,
    created_by: null,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
  },
  cabinets: [],
  photos: [],
  reports: [],
  revisions: [],
  threads: [],
  latestRevisionId: null,
  allGames: [
    {
      id: 'game-1',
      slug: 'maimai-dx',
      name: 'maimai DX',
      short_name: 'maimai',
      publisher: 'SEGA',
    },
  ],
};

describe('Gate E A3.1 — Unsubmitted & canceled media cleanup in Web forms', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteMedia.mockResolvedValue({ ok: true });
  });

  it('discards uploaded problem-report media on Remove and on modal Cancel, and never deletes after successful submit', async () => {
    mockUploadMedia.mockResolvedValue({
      ok: true,
      media: { mediaId: 'media-rep-1', canonicalUrl: null },
    });
    mockSubmitReport.mockResolvedValue({ ok: true, data: { id: 'rep-1' } });

    render(
      <VenueDetailClient
        bundle={BASE_BUNDLE}
        currentUserId="user-1"
        canWrite={true}
        canModerate={false}
      />
    );

    // Open Report Problem modal
    fireEvent.click(screen.getByRole('button', { name: /Report Problem/i }));
    const fileInput = document.getElementById('rep-media') as HTMLInputElement;
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'issue.jpg', { type: 'image/jpeg' });

    // 1) Upload -> click Remove -> triggers deleteMediaWithM8Lifecycle
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => {
      expect(screen.getByText(/Private photo attached/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Remove/i }));
    expect(mockDeleteMedia).toHaveBeenCalledWith('media-rep-1');

    // 2) Upload again -> click Cancel -> triggers deleteMediaWithM8Lifecycle
    mockUploadMedia.mockResolvedValueOnce({
      ok: true,
      media: { mediaId: 'media-rep-2', canonicalUrl: null },
    });
    const fileInput2 = document.getElementById('rep-media') as HTMLInputElement;
    fireEvent.change(fileInput2, { target: { files: [file] } });
    await waitFor(() => {
      expect(screen.getByText(/Private photo attached/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    expect(mockDeleteMedia).toHaveBeenCalledWith('media-rep-2');

    // 3) Reopen, upload, submit successfully -> must NOT discard submitted media
    mockDeleteMedia.mockClear();
    mockUploadMedia.mockResolvedValueOnce({
      ok: true,
      media: { mediaId: 'media-rep-3', canonicalUrl: null },
    });
    fireEvent.click(screen.getByRole('button', { name: /Report Problem/i }));
    const fileInput3 = document.getElementById('rep-media') as HTMLInputElement;
    fireEvent.change(fileInput3, { target: { files: [file] } });
    await waitFor(() => {
      expect(screen.getByText(/Private photo attached/i)).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText(/Short Summary/i), { target: { value: 'Sticky P1 button' } });
    fireEvent.change(screen.getByLabelText(/Details/i), {
      target: { value: 'Button 4 sticks during rapid songs.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Publish Report/i }));
    await waitFor(() => {
      expect(mockSubmitReport).toHaveBeenCalledTimes(1);
    });
    expect(mockDeleteMedia).not.toHaveBeenCalled();
  });

  it('discards orphaned problem-report media when modal is canceled while upload is still in flight', async () => {
    let resolveUpload!: (val: unknown) => void;
    mockUploadMedia.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        })
    );

    render(
      <VenueDetailClient
        bundle={BASE_BUNDLE}
        currentUserId="user-1"
        canWrite={true}
        canModerate={false}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Report Problem/i }));
    const fileInput = document.getElementById('rep-media') as HTMLInputElement;
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'slow.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    // Cancel modal BEFORE upload completes
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    expect(mockDeleteMedia).not.toHaveBeenCalled();

    // Now the in-flight upload resolves -> must be immediately discarded as an orphan
    resolveUpload({ ok: true, media: { mediaId: 'media-orphan-race', canonicalUrl: null } });
    await waitFor(() => {
      expect(mockDeleteMedia).toHaveBeenCalledWith('media-orphan-race');
    });
  });

  it('disables Remove and Cancel and blocks modal close while problem-report submission is pending', async () => {
    let resolveSubmit!: (val: unknown) => void;
    mockUploadMedia.mockResolvedValueOnce({
      ok: true,
      media: { mediaId: 'media-submitting', canonicalUrl: null },
    });
    mockSubmitReport.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSubmit = resolve;
        })
    );

    render(
      <VenueDetailClient
        bundle={BASE_BUNDLE}
        currentUserId="user-1"
        canWrite={true}
        canModerate={false}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Report Problem/i }));
    const fileInput = document.getElementById('rep-media') as HTMLInputElement;
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'issue.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => {
      expect(screen.getByText(/Private photo attached/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/Short Summary/i), { target: { value: 'Screen flicker' } });
    fireEvent.change(screen.getByLabelText(/Details/i), {
      target: { value: 'Monitor flickers intermittently on Cab #1.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Publish Report/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Remove/i })).toBeDisabled();
      expect(screen.getByRole('button', { name: /^Cancel$/i })).toBeDisabled();
    });

    // Attempting Escape close while pending must NOT discard attached media
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(mockDeleteMedia).not.toHaveBeenCalled();

    resolveSubmit({ ok: true, data: { id: 'rep-pending-done' } });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(mockDeleteMedia).not.toHaveBeenCalled();
  });

  it('discards uploaded venue proposal photos on Remove and when canonicalUrl is missing in NewVenueForm', async () => {
    mockUploadMedia
      .mockResolvedValueOnce({
        ok: true,
        media: { mediaId: 'media-vp-1', canonicalUrl: 'https://media.rhyvia.invalid/m/vp/1.webp' },
      })
      .mockResolvedValueOnce({
        ok: true,
        media: { mediaId: 'media-vp-no-url', canonicalUrl: null },
      });

    render(<NewVenueForm games={[{ id: 'game-1', name: 'maimai DX' }]} />);

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'cab.webp', { type: 'image/webp' });

    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Remove photo 1' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo 1' }));
    expect(mockDeleteMedia).toHaveBeenCalledWith('media-vp-1');
    expect(screen.queryByRole('button', { name: 'Remove photo 1' })).not.toBeInTheDocument();

    // Missing canonicalUrl -> must discard uploaded media rather than leaking orphan
    fireEvent.change(fileInput, { target: { files: [file] } });
    await waitFor(() => {
      expect(mockDeleteMedia).toHaveBeenCalledWith('media-vp-no-url');
    });
  });
});
