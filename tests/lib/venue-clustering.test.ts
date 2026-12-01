import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLUSTER_ENGINE_VERSION,
  CLUSTER_PIXEL_RADIUS,
  INDIVIDUAL_MIN_ZOOM,
  COLOCATED_DISTANCE_METERS,
  clusterVenues,
  quantizeZoom,
  fnv1a32Hex,
  deriveInventoryStatus,
  formatCabinetBadge,
  haversineDistanceMeters,
  type ClusterInput,
  type ClusterOutput,
  type ClusterableVenue,
} from '@/lib/venues/cluster-engine';

interface GoldenScenario {
  name: string;
  description: string;
  input: ClusterInput;
  expected: ClusterOutput;
}

interface GoldenFixture {
  schemaVersion: number;
  engineVersion: number;
  constants: {
    clusterPixelRadius: number;
    individualMinZoom: number;
    colocatedDistanceMeters: number;
  };
  scenarios: GoldenScenario[];
}

const GOLDEN_PATH = path.resolve(
  __dirname,
  '../../docs/api/fixtures/venue-clustering-golden.v1.json'
);
const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as GoldenFixture;

describe('CabinetClusterEngine golden fixture parity', () => {
  it('matches engine version and constants declared in venue-clustering-golden.v1.json', () => {
    expect(golden.schemaVersion).toBe(1);
    expect(golden.engineVersion).toBe(CLUSTER_ENGINE_VERSION);
    expect(golden.constants).toEqual({
      clusterPixelRadius: CLUSTER_PIXEL_RADIUS,
      individualMinZoom: INDIVIDUAL_MIN_ZOOM,
      colocatedDistanceMeters: COLOCATED_DISTANCE_METERS,
    });
    expect(golden.scenarios.length).toBeGreaterThanOrEqual(12);
  });

  for (const scenario of golden.scenarios) {
    it(`matches golden scenario: ${scenario.name}`, () => {
      const snapshotBefore = JSON.stringify(scenario.input);
      const actual = clusterVenues(scenario.input);

      expect(actual).toEqual(scenario.expected);
      // Zero input mutation guarantee
      expect(JSON.stringify(scenario.input)).toBe(snapshotBefore);
    });
  }

  it('produces identical output regardless of input venue ordering', () => {
    const baseScenario = golden.scenarios.find(
      (s) => s.name === 'm3_section10_zoom_transition_city_split'
    );
    expect(baseScenario).toBeDefined();
    if (!baseScenario) return;

    const reversed = [...baseScenario.input.venues].reverse();
    const rotated = [
      baseScenario.input.venues[2],
      baseScenario.input.venues[0],
      baseScenario.input.venues[3],
      baseScenario.input.venues[1],
    ];

    expect(clusterVenues({ ...baseScenario.input, venues: reversed })).toEqual(
      baseScenario.expected
    );
    expect(clusterVenues({ ...baseScenario.input, venues: rotated })).toEqual(
      baseScenario.expected
    );
  });
});

describe('CabinetClusterEngine edge cases and pure helpers', () => {
  it('quantizes zoom levels to 0.5 increments clamped to [0, 22]', () => {
    expect(quantizeZoom(-3)).toBe(0);
    expect(quantizeZoom(Number.NaN)).toBe(0);
    expect(quantizeZoom(11.24)).toBe(11);
    expect(quantizeZoom(11.26)).toBe(11.5);
    expect(quantizeZoom(13.8)).toBe(14);
    expect(quantizeZoom(25)).toBe(22);
  });

  it('computes stable FNV-1a 32-bit hex digests matching cross-platform reference vectors', () => {
    expect(fnv1a32Hex('')).toBe('811c9dc5');
    expect(fnv1a32Hex('foobar')).toBe('bf9cf968');
    expect(fnv1a32Hex('a,b')).toHaveLength(8);
  });

  it('derives inventory status and formats badges without turning unknown into 0', () => {
    expect(deriveInventoryStatus(5, false)).toBe('confirmed');
    expect(deriveInventoryStatus(0, true)).toBe('zero_confirmed');
    expect(deriveInventoryStatus(0, false)).toBe('unknown');

    expect(formatCabinetBadge(12, 'confirmed')).toBe('12');
    expect(formatCabinetBadge(0, 'zero_confirmed')).toBe('0');
    expect(formatCabinetBadge(0, 'unknown')).toBe('?');
    expect(formatCabinetBadge(null, 'unknown')).toBe('?');
    expect(formatCabinetBadge(1000, 'confirmed')).toBe('999+');
  });

  it('computes accurate short-range haversine distance for colocated check', () => {
    const dist = haversineDistanceMeters(10.8012, 106.6174, 10.80125, 106.61744);
    expect(dist).toBeGreaterThan(5);
    expect(dist).toBeLessThan(10);
  });

  it('handles empty datasets, invalid coordinates, verifiedOnly, and status filters cleanly', () => {
    const empty = clusterVenues({ venues: [], zoom: 10 });
    expect(empty.totalVenues).toBe(0);
    expect(empty.totalCabinets).toBe(0);
    expect(empty.markers).toEqual([]);
    expect(empty.isExhaustive).toBe(true);

    const mixed: ClusterableVenue[] = [
      {
        id: 'v1',
        slug: 'bad-coord',
        name: 'Bad Coord',
        lat: Number.NaN,
        lng: 139.7,
        status: 'active',
        is_verified: true,
        total_cabinet_count: 5,
        inventory_status: 'confirmed',
        open_reports_count: 0,
        games: [
          {
            slug: 'maimai-dx',
            name: 'maimai DX',
            short_name: 'maimai',
            accent_color: null,
            cabinet_count: 5,
            working_count: 5,
          },
        ],
      },
      {
        id: 'v2',
        slug: 'temp-closed',
        name: 'Temp Closed',
        lat: 35.66,
        lng: 139.7,
        status: 'temporarily_closed',
        is_verified: true,
        total_cabinet_count: 4,
        inventory_status: 'confirmed',
        open_reports_count: 0,
        games: [
          {
            slug: 'maimai-dx',
            name: 'maimai DX',
            short_name: 'maimai',
            accent_color: null,
            cabinet_count: 4,
            working_count: 4,
          },
        ],
      },
      {
        id: 'v3',
        slug: 'unverified-active',
        name: 'Unverified Active',
        lat: 35.67,
        lng: 139.71,
        status: 'active',
        is_verified: false,
        total_cabinet_count: 6,
        inventory_status: 'confirmed',
        open_reports_count: 0,
        games: [
          {
            slug: 'maimai-dx',
            name: 'maimai DX',
            short_name: 'maimai',
            accent_color: null,
            cabinet_count: 6,
            working_count: 6,
          },
        ],
      },
    ];

    const filtered = clusterVenues({
      venues: mixed,
      zoom: 14,
      filter: { status: 'active', verifiedOnly: false },
    });
    expect(filtered.totalVenues).toBe(1);
    expect(filtered.totalCabinets).toBe(6);

    const verifiedOnly = clusterVenues({
      venues: mixed,
      zoom: 14,
      filter: { status: 'active', verifiedOnly: true },
    });
    expect(verifiedOnly.totalVenues).toBe(0);
  });

  it('matches pinned cross-repo SHA-256 checksums for all shared M3 v1 fixtures', () => {
    const fixturesDir = path.resolve(__dirname, '../../docs/api/fixtures');
    const manifest = fs
      .readFileSync(path.join(fixturesDir, 'CHECKSUMS.sha256'), 'utf8')
      .trim()
      .split(/\r?\n/);

    expect(manifest.length).toBe(3);
    for (const entry of manifest) {
      const [expectedHash, fileName] = entry.trim().split(/\s+/);
      expect(expectedHash).toMatch(/^[0-9a-f]{64}$/);
      expect(fileName).toBeTruthy();
      const digest = crypto
        .createHash('sha256')
        .update(fs.readFileSync(path.join(fixturesDir, fileName)))
        .digest('hex');
      expect(digest).toBe(expectedHash);
    }
  });
});
