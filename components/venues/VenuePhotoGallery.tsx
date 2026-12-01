'use client';

import { useState, useTransition } from 'react';
import { Camera, ImagePlus, Trash2, Upload } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { FieldLabel, Input, Select } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { addVenuePhotoAction, deleteVenuePhotoAction } from '@/actions/venue-photos';
import { uploadVenuePhotoFile } from '@/lib/media/upload';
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
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const safePhotos = photos.filter((p) => isSafeMediaHttpsUrl(p.media_url));

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setUploading(true);
    try {
      const res = await uploadVenuePhotoFile(file);
      if (res.ok) {
        setUploadedUrl(res.url);
      } else {
        setErrorMsg(res.message);
      }
    } finally {
      setUploading(false);
      event.target.value = '';
    }
  };

  const handleSavePhoto = (event: React.FormEvent) => {
    event.preventDefault();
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
        caption,
        photoType,
      });
      if (res.ok) {
        setUploadOpen(false);
        setUploadedUrl(null);
        setCaption('');
        setCabinetId('');
      } else {
        setErrorMsg(res.message);
      }
    });
  };

  const handleDelete = (photoId: string) => {
    startTransition(async () => {
      const res = await deleteVenuePhotoAction(photoId, venueSlug);
      if (res.ok) {
        setLightboxPhoto(null);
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
              setUploadOpen(true);
            }}
          >
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
            Add Photo
          </Button>
        ) : null}
      </div>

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
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={photo.media_url}
                  alt={photo.caption || `${venueName} — ${PHOTO_TYPE_LABELS[photo.photo_type]}`}
                  loading="lazy"
                  referrerPolicy="no-referrer"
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
        description="Upload a real photo of the cabinets, screen condition, or arcade floor atmosphere (JPG/PNG/WebP/AVIF, max 8 MB)."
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
              <span>{uploading ? 'Uploading image...' : 'Choose image file (up to 8 MB)'}</span>
              <input
                id="venue-photo-file"
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                disabled={uploading}
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>
          </div>

          {uploadedUrl ? (
            <div className="overflow-hidden rounded-xl border border-line bg-subtle">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={uploadedUrl}
                alt="Uploaded venue preview"
                referrerPolicy="no-referrer"
                className="max-h-56 w-full object-cover"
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
            <div className="overflow-hidden rounded-xl border border-line bg-subtle">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={lightboxPhoto.media_url}
                alt={lightboxPhoto.caption || venueName}
                referrerPolicy="no-referrer"
                className="max-h-[60dvh] w-full object-contain"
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
              {(canModerate ||
                (canWrite && isOwnedByCurrentUser(currentUserId, lightboxPhoto.uploaded_by))) ? (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={isPending}
                  onClick={() => handleDelete(lightboxPhoto.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Delete Photo
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
