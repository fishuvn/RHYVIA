'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { Camera, Plus, Search, Trash2, Upload } from 'lucide-react';
import { Button, buttonLinkClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { FieldLabel, Input, Select, Textarea } from '@/components/ui/Input';
import { PinPicker } from '@/components/map/PinPicker';
import { submitNewVenueRequestAction } from '@/actions/venue-changes';
import {
  deleteMediaWithM8Lifecycle,
  uploadMediaWithM8Lifecycle,
} from '@/lib/media/client';
import type { PaymentType, VenuePhotoType } from '@/lib/types/database';

interface GameOption {
  id: string;
  name: string;
}

interface NewCabinetRow {
  gameId: string;
  label: string;
  versionEdition: string;
  paymentType: PaymentType;
  priceAmount: string;
  priceCurrency: string;
}

interface NewVenuePhotoRow {
  mediaId?: string;
  mediaUrl: string;
  photoType: VenuePhotoType;
  caption: string;
}

interface GeocodeSuggestion {
  label: string;
  lat: number;
  lng: number;
  city?: string | null;
  countryCode?: string | null;
}

export function NewVenueForm({ games }: { games: GameOption[] }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [suggestions, setSuggestions] = useState<GeocodeSuggestion[]>([]);
  const [searching, setSearching] = useState(false);

  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [region, setRegion] = useState('');
  const [countryCode, setCountryCode] = useState('');
  const [lat, setLat] = useState(35.6983);
  const [lng, setLng] = useState(139.7731);
  const [hoursText, setHoursText] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');

  const [cabinets, setCabinets] = useState<NewCabinetRow[]>(() =>
    games[0]
      ? [
          {
            gameId: games[0].id,
            label: 'Cab #1',
            versionEdition: '',
            paymentType: 'card',
            priceAmount: '',
            priceCurrency: '',
          },
        ]
      : []
  );

  const [photos, setPhotos] = useState<NewVenuePhotoRow[]>([]);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const handlePhotoUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? []);
    if (selected.length === 0) return;

    const remaining = Math.max(0, 8 - photos.length);
    if (remaining === 0) {
      setErrorMessage('You can attach up to 8 venue photos per submission.');
      event.target.value = '';
      return;
    }

    setErrorMessage(null);
    setUploadingPhoto(true);
    try {
      const added: NewVenuePhotoRow[] = [];
      for (const file of selected.slice(0, remaining)) {
        const res = await uploadMediaWithM8Lifecycle({
          file,
          purpose: 'venue_photo',
        });
        if (res.ok && res.media.canonicalUrl) {
          added.push({
            mediaId: res.media.mediaId,
            mediaUrl: res.media.canonicalUrl,
            photoType: 'cabinet',
            caption: '',
          });
        } else {
          if (res.ok && res.media.mediaId) {
            void deleteMediaWithM8Lifecycle(res.media.mediaId);
          }
          setErrorMessage(res.ok ? 'Uploaded media did not return a public URL.' : res.message);
          break;
        }
      }
      if (added.length > 0) {
        setPhotos((prev) => [...prev, ...added]);
      }
    } finally {
      setUploadingPhoto(false);
      event.target.value = '';
    }
  };

  const handleGeocodeSearch = async () => {
    if (searchQuery.trim().length < 2) return;
    setSearching(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(searchQuery.trim())}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setErrorMessage(body.error ?? 'Address lookup failed.');
        setSuggestions([]);
      } else {
        const body = await res.json();
        setSuggestions(body.results ?? []);
      }
    } catch {
      setErrorMessage('Could not reach geocoding service.');
    } finally {
      setSearching(false);
    }
  };

  const applySuggestion = (item: GeocodeSuggestion) => {
    setLat(item.lat);
    setLng(item.lng);
    if (!address) setAddress(item.label);
    if (item.city && !city) setCity(item.city);
    if (item.countryCode && !countryCode) setCountryCode(item.countryCode.toUpperCase());
    setSuggestions([]);
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);

    startTransition(async () => {
      const res = await submitNewVenueRequestAction({
        reason,
        payload: {
          name: name.trim(),
          address: address.trim(),
          city: city.trim(),
          region: region.trim() || null,
          countryCode: countryCode.trim().toUpperCase(),
          lat,
          lng,
          hoursText: hoursText.trim() || null,
          websiteUrl: websiteUrl.trim() || null,
          notes: notes.trim() || null,
          cabinets: cabinets
            .filter((c) => c.gameId && c.label.trim())
            .map((c) => ({
              gameId: c.gameId,
              label: c.label.trim(),
              versionEdition: c.versionEdition.trim() || null,
              paymentType: c.paymentType,
              priceAmount: c.priceAmount === '' ? null : Number(c.priceAmount),
              priceCurrency: c.priceCurrency.trim() || null,
            })),
          photos: photos.map((p) => ({
            mediaUrl: p.mediaUrl,
            photoType: p.photoType,
            caption: p.caption.trim() || null,
          })),
        },
      });

      if (res.ok) {
        setSubmittedId(res.data.id);
      } else {
        setErrorMessage(res.message);
      }
    });
  };

  if (submittedId) {
    return (
      <Card className="p-8 text-center space-y-4">
        <h2 className="text-2xl font-extrabold text-ink">Arcade Submitted for Review</h2>
        <p className="text-sm text-ink-secondary max-w-md mx-auto">
          Your proposal has entered the moderator queue. Once approved, it will appear on the
          worldwide map with an auditable revision record.
        </p>
        <div className="flex flex-wrap justify-center gap-3 pt-2">
          <Link href="/map" className={buttonLinkClasses('primary', 'md')}>
            Return to Map
          </Link>
          <Link href="/profile" className={buttonLinkClasses('secondary', 'md')}>
            Track in Profile
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {errorMessage ? (
        <div role="alert" className="rounded-lg border border-broken/30 bg-broken-bg px-4 py-3 text-sm text-broken">
          {errorMessage}
        </div>
      ) : null}

      <Card className="p-6 space-y-4">
        <h2 className="text-lg font-bold text-ink">Location &amp; Map Pin</h2>
        <div className="flex gap-2">
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search mall, station, or address to jump pin..."
            aria-label="Search address for pin placement"
          />
          <Button variant="secondary" onClick={handleGeocodeSearch} disabled={searching}>
            <Search className="h-4 w-4" aria-hidden="true" />
            {searching ? 'Searching...' : 'Locate'}
          </Button>
        </div>

        {suggestions.length > 0 ? (
          <ul className="divide-y divide-line rounded-lg border border-line bg-ground text-sm">
            {suggestions.map((item, i) => (
              <li key={`${item.lat}-${item.lng}-${i}`}>
                <button
                  type="button"
                  onClick={() => applySuggestion(item)}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-subtle cursor-pointer"
                >
                  <span className="font-medium text-ink">{item.label}</span>
                  <span className="ml-2 font-mono text-xs text-ink-muted">
                    ({item.lat.toFixed(4)}, {item.lng.toFixed(4)})
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        <PinPicker
          lat={lat}
          lng={lng}
          onChange={(coords) => {
            setLat(coords.lat);
            setLng(coords.lng);
          }}
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <FieldLabel htmlFor="new-lat">Latitude</FieldLabel>
            <Input
              id="new-lat"
              type="number"
              step="any"
              min={-90}
              max={90}
              value={Number.isFinite(lat) ? lat : ''}
              onChange={(e) => {
                const raw = e.target.value.trim();
                if (!raw) return;
                const parsed = Number(raw);
                if (Number.isFinite(parsed) && parsed >= -90 && parsed <= 90) {
                  setLat(parsed);
                }
              }}
              className="font-mono"
              required
            />
          </div>
          <div>
            <FieldLabel htmlFor="new-lng">Longitude</FieldLabel>
            <Input
              id="new-lng"
              type="number"
              step="any"
              min={-180}
              max={180}
              value={Number.isFinite(lng) ? lng : ''}
              onChange={(e) => {
                const raw = e.target.value.trim();
                if (!raw) return;
                const parsed = Number(raw);
                if (Number.isFinite(parsed) && parsed >= -180 && parsed <= 180) {
                  setLng(parsed);
                }
              }}
              className="font-mono"
              required
            />
          </div>
        </div>
      </Card>

      <Card className="p-6 space-y-4">
        <h2 className="text-lg font-bold text-ink">Venue Details</h2>
        <div>
          <FieldLabel htmlFor="new-name">Arcade Name</FieldLabel>
          <Input
            id="new-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            placeholder="e.g., Round1 Shinjuku"
          />
        </div>
        <div>
          <FieldLabel htmlFor="new-address">Street Address</FieldLabel>
          <Input
            id="new-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            required
            placeholder="Building, street, floor..."
          />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <FieldLabel htmlFor="new-city">City</FieldLabel>
            <Input
              id="new-city"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              required
            />
          </div>
          <div>
            <FieldLabel htmlFor="new-region">State / Prefecture (optional)</FieldLabel>
            <Input
              id="new-region"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
            />
          </div>
          <div>
            <FieldLabel htmlFor="new-country">Country Code (ISO-2)</FieldLabel>
            <Input
              id="new-country"
              value={countryCode}
              onChange={(e) => setCountryCode(e.target.value.toUpperCase())}
              required
              maxLength={2}
              placeholder="JP, VN, US..."
              className="uppercase font-mono"
            />
          </div>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <FieldLabel htmlFor="new-hours">Opening Hours (optional)</FieldLabel>
            <Input
              id="new-hours"
              value={hoursText}
              onChange={(e) => setHoursText(e.target.value)}
              placeholder="10:00–23:00 daily"
            />
          </div>
          <div>
            <FieldLabel htmlFor="new-website">Website (optional)</FieldLabel>
            <Input
              id="new-website"
              type="url"
              value={websiteUrl}
              onChange={(e) => setWebsiteUrl(e.target.value)}
              placeholder="https://..."
            />
          </div>
        </div>
        <div>
          <FieldLabel htmlFor="new-notes">Player Notes (optional)</FieldLabel>
          <Textarea
            id="new-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Floor location, card system, queue etiquette..."
          />
        </div>
      </Card>

      <Card className="p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-ink">Initial Rhythm Game Cabinets</h2>
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              setCabinets((prev) => [
                ...prev,
                {
                  gameId: games[0]?.id ?? '',
                  label: `Cab #${prev.length + 1}`,
                  versionEdition: '',
                  paymentType: 'card',
                  priceAmount: '',
                  priceCurrency: '',
                },
              ])
            }
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add Cabinet
          </Button>
        </div>

        {games.length === 0 ? (
          <p className="text-sm text-ink-muted">
            Connect Supabase and run `supabase/seed.sql` to load rhythm game IDs for cabinet linking.
          </p>
        ) : (
          <div className="space-y-3">
            {cabinets.map((cab, idx) => (
              <div
                key={idx}
                className="grid grid-cols-1 gap-2.5 rounded-lg border border-line bg-ground p-3 sm:grid-cols-12"
              >
                <div className="sm:col-span-4">
                  <Select
                    aria-label="Rhythm game"
                    value={cab.gameId}
                    onChange={(e) =>
                      setCabinets((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, gameId: e.target.value } : item))
                      )
                    }
                  >
                    {games.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="sm:col-span-3">
                  <Input
                    aria-label="Cabinet label"
                    value={cab.label}
                    onChange={(e) =>
                      setCabinets((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item))
                      )
                    }
                    placeholder="Cab #1"
                  />
                </div>
                <div className="sm:col-span-2">
                  <Select
                    aria-label="Payment method"
                    value={cab.paymentType}
                    onChange={(e) =>
                      setCabinets((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, paymentType: e.target.value as PaymentType }
                            : item
                        )
                      )
                    }
                  >
                    <option value="card">Card</option>
                    <option value="coins">Coins</option>
                    <option value="cashless">Cashless</option>
                    <option value="both">Both</option>
                  </Select>
                </div>
                <div className="sm:col-span-2">
                  <Input
                    aria-label="Price per credit"
                    type="number"
                    step="0.01"
                    min="0"
                    value={cab.priceAmount}
                    onChange={(e) =>
                      setCabinets((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, priceAmount: e.target.value } : item
                        )
                      )
                    }
                    placeholder="Price"
                  />
                </div>
                <div className="sm:col-span-1 flex items-center justify-end">
                  <button
                    type="button"
                    aria-label={`Remove cabinet row ${idx + 1}`}
                    onClick={() => setCabinets((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-lg p-2 text-ink-muted hover:bg-broken-bg hover:text-broken cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                <div className="sm:col-span-6">
                  <Input
                    aria-label="Version or edition"
                    value={cab.versionEdition}
                    onChange={(e) =>
                      setCabinets((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, versionEdition: e.target.value } : item
                        )
                      )
                    }
                    placeholder="Version / Edition (optional)"
                  />
                </div>
                <div className="sm:col-span-6">
                  <Input
                    aria-label="Price currency"
                    value={cab.priceCurrency}
                    onChange={(e) =>
                      setCabinets((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, priceCurrency: e.target.value } : item
                        )
                      )
                    }
                    placeholder="Currency / unit (JPY, VND, USD, coins)"
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold text-ink">
              <Camera className="h-4 w-4 text-cobalt" aria-hidden="true" />
              Machine &amp; Atmosphere Photos (optional)
            </h2>
            <p className="text-xs text-ink-secondary">
              Add real photos of the rhythm cabinets, play area, or arcade entrance (up to 8 images, JPG/PNG/WebP/AVIF &le; 8 MB).
            </p>
          </div>
          {photos.length < 8 ? (
            <label
              htmlFor="new-venue-photos"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:bg-subtle transition-colors"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              {uploadingPhoto ? 'Uploading...' : `Upload Photo (${photos.length}/8)`}
              <input
                id="new-venue-photos"
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                multiple
                disabled={uploadingPhoto || isPending}
                onChange={handlePhotoUpload}
                className="sr-only"
              />
            </label>
          ) : null}
        </div>

        {photos.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line bg-ground px-4 py-4 text-xs text-ink-muted">
            No photos attached yet. Real machine and floor shots help moderators verify new arcades faster.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {photos.map((photo, idx) => (
              <div
                key={`${photo.mediaUrl}-${idx}`}
                className="rounded-lg border border-line bg-ground p-3 space-y-2.5"
              >
                <div className="relative overflow-hidden rounded-md border border-line bg-subtle aspect-[16/10]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photo.mediaUrl}
                    alt={photo.caption || `Proposed venue photo ${idx + 1}`}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                  {idx === 0 ? (
                    <span className="absolute left-2 top-2 rounded-full bg-ink/80 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-inverse">
                      Cover
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <Select
                    aria-label={`Photo ${idx + 1} category`}
                    value={photo.photoType}
                    onChange={(e) =>
                      setPhotos((prev) =>
                        prev.map((item, i) =>
                          i === idx
                            ? { ...item, photoType: e.target.value as VenuePhotoType }
                            : item
                        )
                      )
                    }
                  >
                    <option value="cabinet">Machine / Cabinet</option>
                    <option value="atmosphere">Arcade Atmosphere</option>
                    <option value="entrance">Entrance / Floor</option>
                    <option value="other">Other</option>
                  </Select>
                  <button
                    type="button"
                    aria-label={`Remove photo ${idx + 1}`}
                    disabled={isPending}
                    onClick={() => {
                      if (photo.mediaId) {
                        void deleteMediaWithM8Lifecycle(photo.mediaId);
                      }
                      setPhotos((prev) => prev.filter((_, i) => i !== idx));
                    }}
                    className="rounded-lg p-2 text-ink-muted hover:bg-broken-bg hover:text-broken disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                <Input
                  aria-label={`Photo ${idx + 1} caption`}
                  value={photo.caption}
                  maxLength={200}
                  onChange={(e) =>
                    setPhotos((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, caption: e.target.value } : item
                      )
                    )
                  }
                  placeholder="Caption (e.g., 2x maimai DX near 3F escalator, bright lighting)"
                />
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="p-6 space-y-4">
        <div>
          <FieldLabel htmlFor="new-reason">Verification Note for Moderators</FieldLabel>
          <Input
            id="new-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
            minLength={3}
            placeholder="e.g., Visited in person this week; confirmed 2x maimai DX and 1x SDVX"
          />
        </div>

        <Button type="submit" size="lg" disabled={isPending || uploadingPhoto}>
          {isPending ? 'Submitting...' : 'Submit Arcade for Verification'}
        </Button>
      </Card>
    </form>
  );
}
