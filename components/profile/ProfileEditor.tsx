'use client';

import { useActionState, useState, useTransition } from 'react';
import { Trash2, Upload, User } from 'lucide-react';
import { MediaImage } from '@/components/media/MediaImage';
import { Button } from '@/components/ui/Button';
import { FieldLabel, Input, Textarea } from '@/components/ui/Input';
import {
  removeProfileAvatarAction,
  updateProfileAction,
  updateProfileAvatarAction,
} from '@/actions/profile';
import { uploadMediaWithM8Lifecycle } from '@/lib/media/client';
import { isSafeMediaHttpsUrl } from '@/lib/media/validation';
import type { ProfileSummary } from '@/lib/types/database';

export function ProfileEditor({ profile }: { profile: ProfileSummary }) {
  const [state, formAction, isPending] = useActionState(updateProfileAction, null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(
    isSafeMediaHttpsUrl(profile.avatar_url) ? profile.avatar_url : null
  );
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarPercent, setAvatarPercent] = useState(0);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [avatarStatus, setAvatarStatus] = useState<string | null>(null);
  const [isAvatarTransition, startAvatarTransition] = useTransition();

  const handleAvatarFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || avatarBusy || profile.is_banned) return;
    setAvatarError(null);
    setAvatarStatus(null);
    setAvatarBusy(true);
    setAvatarPercent(10);

    try {
      const uploadRes = await uploadMediaWithM8Lifecycle({
        file,
        purpose: 'avatar',
        entityId: profile.id,
        onPhaseChange: (_phase, percent) => setAvatarPercent(percent),
      });
      if (!uploadRes.ok) {
        setAvatarError(uploadRes.message);
        return;
      }
      const nextUrl = uploadRes.media.variants.thumb ?? uploadRes.media.canonicalUrl;
      if (!nextUrl) {
        setAvatarError('Avatar upload finalized without a display URL.');
        return;
      }
      startAvatarTransition(async () => {
        const saveRes = await updateProfileAvatarAction({
          mediaId: uploadRes.media.mediaId,
          avatarUrl: nextUrl,
        });
        if (saveRes.ok) {
          setAvatarUrl(saveRes.data.avatarUrl);
          setAvatarStatus('Avatar updated.');
        } else {
          setAvatarError(saveRes.message);
        }
      });
    } finally {
      setAvatarBusy(false);
      setAvatarPercent(0);
      event.target.value = '';
    }
  };

  const handleRemoveAvatar = () => {
    if (avatarBusy || isAvatarTransition || profile.is_banned) return;
    setAvatarError(null);
    setAvatarStatus(null);
    startAvatarTransition(async () => {
      const res = await removeProfileAvatarAction();
      if (res.ok) {
        setAvatarUrl(null);
        setAvatarStatus('Avatar removed.');
      } else {
        setAvatarError(res.message);
      }
    });
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-line bg-ground p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-4">
          <div className="h-16 w-16 shrink-0 overflow-hidden rounded-full border border-line bg-subtle">
            {avatarUrl ? (
              <MediaImage
                fallbackUrl={avatarUrl}
                preferred="thumb"
                width={240}
                height={240}
                alt={`${profile.display_name || profile.username} avatar`}
                fallbackLabel="No avatar"
              />
            ) : (
              <div
                className="flex h-full w-full items-center justify-center text-ink-muted"
                aria-hidden="true"
              >
                <User className="h-7 w-7" />
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-semibold text-ink">Profile Avatar</p>
            <p className="text-xs text-ink-secondary">
              JPG, PNG, WebP, or AVIF up to 4 MB. EXIF metadata is stripped automatically.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <label
                htmlFor="prof-avatar-file"
                className={`inline-flex items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors ${
                  profile.is_banned || avatarBusy
                    ? 'pointer-events-none opacity-50'
                    : 'cursor-pointer hover:border-cobalt'
                }`}
              >
                <Upload className="h-3.5 w-3.5 text-cobalt" aria-hidden="true" />
                <span>
                  {avatarBusy
                    ? `Uploading (${avatarPercent}%)...`
                    : avatarUrl
                      ? 'Replace Avatar'
                      : 'Upload Avatar'}
                </span>
                <input
                  id="prof-avatar-file"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/avif"
                  disabled={profile.is_banned || avatarBusy || isAvatarTransition}
                  onChange={handleAvatarFile}
                  className="sr-only"
                />
              </label>

              {avatarUrl ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={profile.is_banned || avatarBusy || isAvatarTransition}
                  onClick={handleRemoveAvatar}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Remove
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        {avatarError ? (
          <div
            role="alert"
            className="rounded-lg border border-broken/30 bg-broken-bg px-3 py-2 text-xs text-broken"
          >
            {avatarError}
          </div>
        ) : null}

        {avatarStatus ? (
          <div
            role="status"
            className="rounded-lg border border-working/30 bg-working-bg px-3 py-2 text-xs text-working"
          >
            {avatarStatus}
          </div>
        ) : null}
      </div>

      <form action={formAction} className="space-y-4">
        {state && !state.ok ? (
          <div
            role="alert"
            className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken"
          >
            {state.message}
          </div>
        ) : null}

        {state && state.ok ? (
          <div
            role="status"
            className="rounded-lg border border-working/30 bg-working-bg px-3.5 py-2.5 text-sm text-working"
          >
            Profile updated.
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <FieldLabel htmlFor="prof-username">Username</FieldLabel>
            <Input
              id="prof-username"
              name="username"
              defaultValue={profile.username}
              required
              minLength={3}
              maxLength={32}
              pattern="^[a-zA-Z0-9_-]+$"
              disabled={profile.is_banned}
            />
            {state && !state.ok && state.fieldErrors?.username ? (
              <p className="mt-1 text-xs text-broken">{state.fieldErrors.username[0]}</p>
            ) : null}
          </div>

          <div>
            <FieldLabel htmlFor="prof-display">Display Name</FieldLabel>
            <Input
              id="prof-display"
              name="displayName"
              defaultValue={profile.display_name ?? ''}
              maxLength={64}
              placeholder="Optional public name"
              disabled={profile.is_banned}
            />
          </div>
        </div>

        <div>
          <FieldLabel htmlFor="prof-country">Home Country (ISO 2-letter code)</FieldLabel>
          <Input
            id="prof-country"
            name="homeCountry"
            defaultValue={profile.home_country ?? ''}
            maxLength={2}
            placeholder="VN, JP, AU, US..."
            className="max-w-44 uppercase font-mono"
            disabled={profile.is_banned}
          />
        </div>

        <div>
          <FieldLabel htmlFor="prof-bio">Bio</FieldLabel>
          <Textarea
            id="prof-bio"
            name="bio"
            defaultValue={profile.bio ?? ''}
            maxLength={500}
            placeholder="Favorite rhythm games, home arcade, play style..."
            disabled={profile.is_banned}
          />
        </div>

        <Button type="submit" disabled={isPending || profile.is_banned}>
          {isPending ? 'Saving...' : 'Save Changes'}
        </Button>
      </form>
    </div>
  );
}
