'use client';

import { useState, useTransition } from 'react';
import { Camera, ImagePlus, Trash2, Upload } from 'lucide-react';
import { MediaImage } from '@/components/media/MediaImage';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { FieldLabel, Input, Select } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { addVenuePhotoAction, deleteVenuePhotoAction } from '@/actions/venue-photos';
import { uploadMediaWithM8Lifecycle, type ClientMediaUploadPhase } from '@/lib/media/client';
import { isSafeMediaHttpsUrl } from '@/lib/media/validation';
import { formatAuthorAttribution, isOwnedByCurrentUser } from '@/lib/auth/deleted-user';
import type { VenueCabinetWithGame, VenuePhotoWithAuthor } from '@/lib/data/venue-detail';
import type { VenuePhotoType } from '@/lib/types/database';
import { formatRelativeTime } from '@/lib/utils';

const PHOTO_TYPE_LABELS: Record<VenuePhotoType, string> = {
  cabinet: 'Machine / Cabinet',
  atmosphere: 'Arcade Atmosphere',
  entrance: 'Entrance / Floor',
  other: 'Other',
};

const PHASE_LABELS: Record<ClientMediaUploadPhase, string> = {
  validating: 'Validating image...',
  authorizing: 'Requesting upload grant...',
  uploading: 'Uploading image...',
  finalizing: 'Verifying & stripping EXIF metadata...',
  done: 'Upload ready',
};

export interface VenuePhotoGalleryProps {
  venueId: string;
  venueSlug: string;
  venueName: string;
  photos: VenuePhotoWithAuthor[];
  cabinets: VenueCabinetWithGame[];
  currentUserId: string | null;
  canWrite: boolean;
  canModerate: boolean;
}

export function VenuePhotoGallery({
  venueId,
  venueSlug,
  venueName,
  photos,
  cabinets,
  currentUserId,
  canWrite,
  canModerate,
}: VenuePhotoGalleryProps) {
  const [uploadOpen, setUploadOpen] = useState(false);
  const [lightboxPhoto, setLightboxPhoto] = useState<VenuePhotoWithAuthor | null>(null);
  const [photoType, setPhotoType] = useState<VenuePhotoType>('cabinet');
  const [cabinetId, setCabinetId] = useState('');
  const [caption, setCaption] = useState('');
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);
  const [uploadedMediaId, setUploadedMediaId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadPhase, setUploadPhase] = useState<ClientMediaUploadPhase | null>(null);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const safePhotos = photos.filter((p) => isSafeMediaHttpsUrl(p.media_url));

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || uploading) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setUploading(true);
    setUploadPhase('validating');
    setUploadPercent(5);

    try {
      const res = await uploadMediaWithM8Lifecycle({
        file,
        purpose: 'venue_photo',
        entityId: venueId,
        onPhaseChange: (phase, percent) => {
          setUploadPhase(phase);
          setUploadPercent(percent);
        },
      });
      if (res.ok) {
        const displayUrl = res.media.variants.detail ?? res.media.canonicalUrl;
        if (!displayUrl) {
          setErrorMsg('Upload finalized without a public display URL.');
        } else {
          setUploadedUrl(displayUrl);
          setUploadedMediaId(res.media.mediaId);
        }
      } else {
        setErrorMsg(res.message);
      }
    } finally {
      setUploading(false);
      setUploadPhase(null);
      event.target.value = '';
    }
  };

  const handleSavePhoto = (event: React.FormEvent) => {
    event.preventDefault();
    if (isPending || uploading) return;
    if (!uploadedUrl) {
      setErrorMsg('Upload an image first.');
      return;
    }
    setErrorMsg(null);
    startTransition(async () => {
      const res = await addVenuePhotoAction({
        venueId,
        venueSlug,
        cabinetId: cabinetId || null,
        mediaUrl: uploadedUrl,
        mediaId: uploadedMediaId,
        caption,
        photoType,
      });
      if (res.ok) {
        setUploadOpen(false);
        setUploadedUrl(null);
        setUploadedMediaId(null);
        setCaption('');
        setCabinetId('');
      } else {
        setErrorMsg(res.message);
      }
    });
  };

  const handleDelete = (photoId: string) => {
    if (isPending) return;
    setErrorMsg(null);
    setStatusMsg(null);
    startTransition(async () => {
      const res = await deleteVenuePhotoAction(photoId, venueSlug);
      if (res.ok) {
        setLightboxPhoto(null);
        if (res.data.deletionStatus === 'queued') {
          setStatusMsg('Photo removed; storage cleanup has been queued automatically.');
        }
      } else {
        setErrorMsg(res.message);
      }
    });
  };

  return (
    <section aria-labelledby="venue-photos-heading" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="venue-photos-heading"
          className="flex items-center gap-2 text-base font-bold text-ink"
        >
          <Camera className="h-4 w-4 text-cobalt" aria-hidden="true" />
          Machine &amp; Atmosphere Photos
          <span className="font-mono text-xs font-normal text-ink-muted tabular-nums">
            ({safePhotos.length})
          </span>
        </h2>

        {canWrite ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setErrorMsg(null);
              setStatusMsg(null);
              setUploadOpen(true);
            }}
          >
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
            Add Photo
          </Button>
        ) : null}
      </div>

      {statusMsg ? (
        <div
          role="status"
          className="rounded-lg border border-working/30 bg-working-bg px-3.5 py-2.5 text-sm text-working"
        >
          {statusMsg}
        </div>
      ) : null}

      {safePhotos.length === 0 ? (
        <Card className="p-5 flex flex-wrap items-center justify-between gap-3 bg-surface">
          <p className="text-sm text-ink-secondary">
            No photos yet for {venueName}. Share real photos of the rhythm machines and arcade
            atmosphere so players know what to expect.
          </p>
          {canWrite ? (
            <Button size="sm" variant="secondary" onClick={() => setUploadOpen(true)}>
              Upload First Photo
            </Button>
          ) : null}
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {safePhotos.map((photo) => (
            <button
              key={photo.id}
              type="button"
              onClick={() => setLightboxPhoto(photo)}
              className="group relative overflow-hidden rounded-xl border border-line bg-subtle text-left transition-transform duration-150 hover:border-line-strong cursor-pointer focus-visible:ring-2 focus-visible:ring-cobalt"
            >
              <div className="aspect-[4/3] w-full overflow-hidden bg-subtle">
                <MediaImage
                  variants={photo.variants}
                  fallbackUrl={photo.media_url}
                  preferred="card"
                  width={640}
                  height={480}
                  alt={photo.caption || `${venueName} — ${PHOTO_TYPE_LABELS[photo.photo_type]}`}
                  className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                />
              </div>
              <div className="p-2.5 bg-surface space-y-1">
                <div className="flex flex-wrap items-center gap-1">
                  <Badge variant={photo.photo_type === 'cabinet' ? 'cobalt' : 'neutral'}>
                    {PHOTO_TYPE_LABELS[photo.photo_type]}
                  </Badge>
                  {photo.cabinet_label ? (
                    <Badge variant="neutral">{photo.cabinet_label}</Badge>
                  ) : null}
                </div>
                {photo.caption ? (
                  <p className="text-xs text-ink-secondary line-clamp-1">{photo.caption}</p>
                ) : null}
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Upload Photo Modal */}
      <Modal
        open={uploadOpen}
        onClose={() => {
          setErrorMsg(null);
          setUploadOpen(false);
        }}
        title="Add Venue or Machine Photo"
        description="Upload a real photo of the cabinets, screen condition, or arcade floor atmosphere (JPG/PNG/WebP/AVIF, max 8 MB; EXIF GPS metadata is stripped automatically)."
      >
        <form onSubmit={handleSavePhoto} className="space-y-4">
          {errorMsg ? (
            <div
              role="alert"
              className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken"
            >
              {errorMsg}
            </div>
          ) : null}

          <div>
            <FieldLabel htmlFor="venue-photo-file">Photo File</FieldLabel>
            <label
              htmlFor="venue-photo-file"
              className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong bg-ground px-4 py-5 text-center text-sm text-ink-secondary hover:border-cobalt hover:text-ink transition-colors"
            >
              <Upload className="h-5 w-5 text-cobalt" aria-hidden="true" />
              <span>
                {uploading && uploadPhase
                  ? `${PHASE_LABELS[uploadPhase]} (${uploadPercent}%)`
                  : 'Choose image file (up to 8 MB)'}
              </span>
              <input
                id="venue-photo-file"
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                disabled={uploading}
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>
            {uploading ? (
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={uploadPercent}
                className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-subtle"
              >
                <div
                  className="h-full bg-cobalt transition-all duration-150"
                  style={{ width: `${uploadPercent}%` }}
                />
              </div>
            ) : null}
          </div>

          {uploadedUrl ? (
            <div className="aspect-[4/3] max-h-56 w-full overflow-hidden rounded-xl border border-line bg-subtle">
              <MediaImage
                fallbackUrl={uploadedUrl}
                preferred="card"
                width={640}
                height={480}
                alt="Uploaded venue preview"
                className="h-full w-full object-cover"
              />
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="venue-photo-type">Photo Category</FieldLabel>
              <Select
                id="venue-photo-type"
                value={photoType}
                onChange={(e) => setPhotoType(e.target.value as VenuePhotoType)}
              >
                <option value="cabinet">Machine / Cabinet</option>
                <option value="atmosphere">Arcade Atmosphere</option>
                <option value="entrance">Entrance / Floor</option>
                <option value="other">Other</option>
              </Select>
            </div>

            <div>
              <FieldLabel htmlFor="venue-photo-cab">Linked Cabinet (optional)</FieldLabel>
              <Select
                id="venue-photo-cab"
                value={cabinetId}
                onChange={(e) => setCabinetId(e.target.value)}
              >
                <option value="">General venue view</option>
                {cabinets.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.game?.name ?? 'Game'} — {c.label}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="venue-photo-caption">Caption (optional)</FieldLabel>
            <Input
              id="venue-photo-caption"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              maxLength={240}
              placeholder="e.g., 2x maimai DX PRiSM near the back wall, well-lit and spacious"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setUploadOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isPending || uploading || !uploadedUrl}>
              {isPending ? 'Saving...' : 'Publish Photo'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Photo Lightbox Modal */}
      <Modal
        open={Boolean(lightboxPhoto)}
        onClose={() => setLightboxPhoto(null)}
        title={
          lightboxPhoto
            ? `${PHOTO_TYPE_LABELS[lightboxPhoto.photo_type]}${lightboxPhoto.cabinet_label ? ` · ${lightboxPhoto.cabinet_label}` : ''}`
            : 'Venue Photo'
        }
        className="max-w-2xl"
      >
        {lightboxPhoto ? (
          <div className="space-y-4">
            {errorMsg ? (
              <div
                role="alert"
                className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken"
              >
                {errorMsg}
              </div>
            ) : null}
            <div className="aspect-[4/3] max-h-[60dvh] w-full overflow-hidden rounded-xl border border-line bg-subtle">
              <MediaImage
                variants={lightboxPhoto.variants}
                fallbackUrl={lightboxPhoto.media_url}
                preferred="detail"
                width={1600}
                height={1200}
                alt={lightboxPhoto.caption || venueName}
                className="h-full w-full object-contain"
              />
            </div>
            {lightboxPhoto.caption ? (
              <p className="text-sm text-ink">{lightboxPhoto.caption}</p>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
              <span>
                Uploaded by {formatAuthorAttribution(lightboxPhoto.uploader_username)} &middot;{' '}
                {formatRelativeTime(lightboxPhoto.created_at)}
              </span>
              {canModerate ||
              (canWrite && isOwnedByCurrentUser(currentUserId, lightboxPhoto.uploaded_by)) ? (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={isPending}
                  onClick={() => handleDelete(lightboxPhoto.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {isPending ? 'Deleting...' : 'Delete Photo'}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
