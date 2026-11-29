'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/Button';
import { FieldLabel, Input, Textarea } from '@/components/ui/Input';
import { updateProfileAction } from '@/actions/profile';
import type { ProfileSummary } from '@/lib/supabase/server';

export function ProfileEditor({ profile }: { profile: ProfileSummary }) {
  const [state, formAction, isPending] = useActionState(updateProfileAction, null);

  return (
    <form action={formAction} className="space-y-4">
      {state && !state.ok ? (
        <div role="alert" className="rounded-lg border border-broken/30 bg-broken-bg px-3.5 py-2.5 text-sm text-broken">
          {state.message}
        </div>
      ) : null}

      {state && state.ok ? (
        <div role="status" className="rounded-lg border border-working/30 bg-working-bg px-3.5 py-2.5 text-sm text-working">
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
  );
}
