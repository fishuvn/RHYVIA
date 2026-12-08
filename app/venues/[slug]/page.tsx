import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, CheckCircle2, Clock, ExternalLink, Globe, MapPin } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { buttonLinkClasses } from '@/components/ui/Button';
import { VenueDetailClient } from '@/components/venues/VenueDetailClient';
import { getCachedPublicVenueDetail, getVenueDetailBySlug } from '@/lib/data/venue-detail';
import { getCurrentUserWithProfile } from '@/lib/supabase/server';
import { countryCodeToName } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const bundle = await getCachedPublicVenueDetail(slug);
  if (!bundle) {
    return { title: 'Venue Not Found' };
  }
  return {
    title: `${bundle.venue.name} (${bundle.venue.city})`,
    description: `${bundle.venue.name} in ${bundle.venue.city}, ${countryCodeToName(bundle.venue.country_code)} — live rhythm-game cabinet status, problem reports, and venue forum.`,
  };
}

export default async function VenueDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { profile } = await getCurrentUserWithProfile();
  const bundle = await getVenueDetailBySlug(slug, profile?.id ?? null);

  if (!bundle) {
    notFound();
  }

  const { venue } = bundle;
  const canWrite = Boolean(profile && !profile.is_banned);
  const canModerate = Boolean(
    profile && !profile.is_banned && (profile.role === 'moderator' || profile.role === 'admin')
  );
  const googleMapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${venue.lat},${venue.lng}`)}`;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8 space-y-8">
      <div>
        <Link
          href="/map"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-secondary hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Map
        </Link>

        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
                {venue.name}
              </h1>
              {venue.is_verified ? (
                <Badge variant="verified">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Verified
                </Badge>
              ) : null}
              <Badge
                variant={
                  venue.status === 'active'
                    ? 'working'
                    : venue.status === 'temporarily_closed'
                      ? 'minor'
                      : 'broken'
                }
              >
                {venue.status.replace('_', ' ')}
              </Badge>
            </div>

            <p className="flex items-start gap-1.5 text-sm text-ink-secondary">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-vermilion" aria-hidden="true" />
              <span>
                {venue.address} &middot; {venue.city}
                {venue.region ? `, ${venue.region}` : ''}, {countryCodeToName(venue.country_code)}
              </span>
            </p>

            <div className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
              <span className="font-mono tabular-nums">
                {venue.lat.toFixed(5)}, {venue.lng.toFixed(5)}
              </span>
              {venue.hours_text ? (
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  {venue.hours_text}
                </span>
              ) : null}
              {venue.website_url ? (
                <a
                  href={venue.website_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-cobalt hover:underline"
                >
                  <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                  Official Website
                </a>
              ) : null}
            </div>
          </div>

          <a
            href={googleMapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonLinkClasses('secondary', 'sm')}
          >
            Open in Google Maps
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>

        {venue.notes ? (
          <p className="mt-4 max-w-3xl rounded-xl border border-line bg-surface px-4 py-3 text-sm leading-relaxed text-ink-secondary">
            {venue.notes}
          </p>
        ) : null}
      </div>

      <VenueDetailClient
        bundle={bundle}
        currentUserId={profile?.id ?? null}
        canWrite={canWrite}
        canModerate={canModerate}
      />
    </div>
  );
}
