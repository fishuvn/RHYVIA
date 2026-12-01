import { describe, it, expect } from 'vitest';
import {
  buildMarkersGeoJson,
  computeClusterZoomPlan,
  describeInventoryStatus,
  formatDistanceCompact,
  formatFreshnessTimestamp,
  hasMeaningfulBoundsShift,
} from '@/lib/venues/map-discovery';
import {
  clusterVenues,
  type ClusterableVenue,
  type GroupClusterMarker,
} from '@/lib/venues/cluster-engine';

const SAMPLE_VENUES: ClusterableVenue[] = [
  {
    id: 'v-a',
    slug: 'round1-shibuya',
    name: 'Round1 Shibuya',
    lat: 35.6619,
    lng: 139.6987,
    status: 'active',
    is_verified: true,
    total_cabinet_count: 12,
    inventory_status: 'confirmed',
    open_reports_count: 0,
    games: [
      {
        slug: 'maimai-dx',
        name: 'maimai DX',
        short_name: 'maimai',
        accent_color: '#2563eb',
        cabinet_count: 12,
        working_count: 12,
      },
    ],
  },
  {
    id: 'v-b',
    slug: 'gigo-shibuya',
    name: 'GiGO Shibuya',
    lat: 35.6594,
    lng: 139.7016,
    status: 'active',
    is_verified: false,
    total_cabinet_count: 0,
    inventory_status: 'unknown',
    open_reports_count: 1,
    games: [],
  },
  {
    id: 'v-c',
    slug: 'verified-empty',
    name: 'Verified Empty',
    lat: 35.71,
    lng: 139.77,
    status: 'active',
    is_verified: true,
    total_cabinet_count: 0,
    inventory_status: 'zero_confirmed',
    open_reports_count: 0,
    games: [],
  },
];

describe('map-discovery GeoJSON and viewport helpers', () => {
  it('builds flat GeoJSON features carrying cabinet totals and badges from CabinetClusterEngine', () => {
    const zoomedOut = clusterVenues({ venues: SAMPLE_VENUES, zoom: 8 });
    expect(zoomedOut.markers).toHaveLength(1);
    const cluster = zoomedOut.markers[0] as GroupClusterMarker;

    const geo = buildMarkersGeoJson(zoomedOut.markers, cluster.id);
    expect(geo.features).toHaveLength(1);
    expect(geo.features[0].properties).toMatchObject({
      kind: 'cluster',
      id: cluster.id,
      badgeLabel: '12',
      cabinetCount: 12,
      venueCount: 3,
      unknownInventoryVenueCount: 1,
      selected: true,
    });

    const zoomedIn = clusterVenues({ venues: SAMPLE_VENUES, zoom: 14 });
    const geoIn = buildMarkersGeoJson(zoomedIn.markers, 'venue:v-a');
    expect(geoIn.features).toHaveLength(3);
    const bySlug = new Map(geoIn.features.map((f) => [f.properties.slug, f.properties]));
    expect(bySlug.get('round1-shibuya')).toMatchObject({
      kind: 'venue',
      badgeLabel: '12',
      inventoryStatus: 'confirmed',
      selected: true,
    });
    expect(bySlug.get('gigo-shibuya')).toMatchObject({
      kind: 'venue',
      badgeLabel: '?',
      inventoryStatus: 'unknown',
      selected: false,
    });
    expect(bySlug.get('verified-empty')).toMatchObject({
      kind: 'venue',
      badgeLabel: '0',
      inventoryStatus: 'zero_confirmed',
      selected: false,
    });
  });

  it('detects meaningful viewport pan/zoom shifts while ignoring tiny micro-movements', () => {
    const base = { minLat: 35.5, minLng: 139.5, maxLat: 35.8, maxLng: 139.9 };

    // Tiny pan (~2% shift) and tiny zoom delta -> false
    expect(
      hasMeaningfulBoundsShift(
        base,
        { minLat: 35.505, minLng: 139.505, maxLat: 35.805, maxLng: 139.905 },
        11,
        11.2
      )
    ).toBe(false);

    // Meaningful pan (~30% shift) -> true
    expect(
      hasMeaningfulBoundsShift(
        base,
        { minLat: 35.6, minLng: 139.5, maxLat: 35.9, maxLng: 139.9 },
        11,
        11
      )
    ).toBe(true);

    // Meaningful zoom delta >= 1.25 -> true
    expect(hasMeaningfulBoundsShift(base, base, 10, 11.5)).toBe(true);

    // Antimeridian crossing pan -> true
    expect(
      hasMeaningfulBoundsShift(
        { minLat: -20, minLng: 175, maxLat: -15, maxLng: -175 },
        { minLat: -20, minLng: 179, maxLat: -15, maxLng: -171 },
        7,
        7
      )
    ).toBe(true);
  });

  it('computes safe zoom plans for normal and colocated clusters', () => {
    const normalCluster: GroupClusterMarker = {
      kind: 'cluster',
      id: 'cluster:11111111',
      lat: 35.68,
      lng: 139.73,
      totalCabinets: 48,
      venueCount: 4,
      unknownInventoryVenueCount: 0,
      badgeLabel: '48',
      summaryLabel: '48 cabinets · 4 venues',
      isColocated: false,
      bounds: { minLat: 35.65, minLng: 139.69, maxLat: 35.7, maxLng: 139.77 },
      memberVenueIds: ['a', 'b', 'c', 'd'],
    };

    const plan = computeClusterZoomPlan(normalCluster, 8);
    expect(plan.zoom).toBeGreaterThanOrEqual(14);
    expect(plan.bounds).toEqual(normalCluster.bounds);

    const colocatedPlan = computeClusterZoomPlan({ ...normalCluster, isColocated: true }, 15);
    expect(colocatedPlan.bounds).toBeUndefined();
    expect(colocatedPlan.zoom).toBe(16);
  });

  it('describes inventory statuses with distinct non-color text labels and formats freshness/distance', () => {
    expect(describeInventoryStatus('confirmed', 12).label).toBe('12 confirmed cabinets');
    expect(describeInventoryStatus('zero_confirmed', 0).label).toBe(
      'Moderator verified: 0 cabinets'
    );
    expect(describeInventoryStatus('unknown', null).label).toBe('Inventory unconfirmed');

    const now = new Date('2026-12-01T12:00:00Z');
    expect(formatFreshnessTimestamp('2026-12-01T11:30:00Z', now)).toBe('Just now');
    expect(formatFreshnessTimestamp('2026-12-01T06:00:00Z', now)).toBe('6h ago');
    expect(formatFreshnessTimestamp('2026-11-30T10:00:00Z', now)).toBe('Yesterday');
    expect(formatFreshnessTimestamp('2026-10-15T09:30:00Z', now)).toBe('Oct 15, 2026');
    expect(formatFreshnessTimestamp(null, now)).toBeNull();

    expect(formatDistanceCompact(0.35)).toBe('350 m');
    expect(formatDistanceCompact(4.26)).toBe('4.3 km');
    expect(formatDistanceCompact(18.4)).toBe('18 km');
  });
});
