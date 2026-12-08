import type { UserRole } from '@/lib/auth/route-policy';

export type { UserRole };

export type VenueStatus = 'active' | 'temporarily_closed' | 'permanently_closed';
export type InventoryStatus = 'confirmed' | 'zero_confirmed' | 'unknown';
export type PaymentType = 'coins' | 'card' | 'cashless' | 'both';
export type CabinetCondition = 'working' | 'minor_issue' | 'out_of_order' | 'unknown';
export type ReportCategory =
  | 'hardware_issue'
  | 'network_offline'
  | 'payment_issue'
  | 'venue_closed'
  | 'wrong_location'
  | 'other';
export type ReportSeverity = 'low' | 'medium' | 'high';
export type ReportStatus = 'open' | 'acknowledged' | 'resolved' | 'dismissed';
export type ReportMediaType = 'image' | 'video';
export type VenuePhotoType = 'cabinet' | 'atmosphere' | 'entrance' | 'other';
export type ChangeRequestType = 'create_venue' | 'update_venue' | 'cabinet_change';
export type ChangeRequestStatus = 'pending' | 'approved' | 'rejected';
export type VenueRevisionAction = 'created' | 'updated' | 'cabinets_updated' | 'reverted';
export type ForumVoteTargetType = 'thread' | 'post';
export type ContentFlagTargetType = 'thread' | 'post' | 'problem_report';
export type ContentFlagStatus = 'open' | 'resolved' | 'dismissed';
export type SongSortOption = 'release_date_desc' | 'level_desc' | 'level_asc' | 'title_asc';

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

// -----------------------------------------------------------------------------
// Table Row Types
// -----------------------------------------------------------------------------

export type Profile = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  avatar_media_id?: string | null;
  bio: string | null;
  home_country: string | null;
  role: UserRole;
  is_banned: boolean;
  created_at: string;
  updated_at: string;
};

export interface ProfileSummary {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  avatar_media_id?: string | null;
  bio: string | null;
  home_country: string | null;
  role: UserRole;
  is_banned: boolean;
  created_at: string;
}

export type Game = {
  id: string;
  slug: string;
  name: string;
  short_name: string;
  publisher: string;
  accent_color: string | null;
  is_active: boolean;
  sort_order: number;
  created_at: string;
};

export type Venue = {
  id: string;
  slug: string;
  name: string;
  address: string;
  city: string;
  region: string | null;
  country_code: string;
  lat: number;
  lng: number;
  hours_text: string | null;
  website_url: string | null;
  notes: string | null;
  status: VenueStatus;
  is_verified: boolean;
  verified_by: string | null;
  verified_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type VenueCabinet = {
  id: string;
  venue_id: string;
  game_id: string;
  label: string;
  version_edition: string | null;
  payment_type: PaymentType;
  price_amount: number | null;
  price_currency: string | null;
  condition: CabinetCondition;
  condition_note: string | null;
  last_confirmed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type CabinetConfirmation = {
  user_id: string;
  cabinet_id: string;
  last_confirmed_at: string;
};

export type VenuePhoto = {
  id: string;
  venue_id: string;
  cabinet_id: string | null;
  uploaded_by: string | null;
  media_id?: string | null;
  media_url: string;
  variants?: { thumb?: string; card?: string; detail?: string } | null;
  caption: string | null;
  photo_type: VenuePhotoType;
  is_cover: boolean;
  client_request_id?: string | null;
  created_at: string;
};

export type VenuePhotoProposalPayload = {
  media_url: string;
  caption?: string | null;
  photo_type: VenuePhotoType;
};

export type ProblemReport = {
  id: string;
  venue_id: string;
  cabinet_id: string | null;
  reporter_id: string | null;
  category: ReportCategory;
  severity: ReportSeverity;
  title: string;
  description: string;
  media_url: string | null;
  media_type: ReportMediaType | null;
  status: ReportStatus;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  client_request_id?: string | null;
  created_at: string;
};

export type CabinetAddPayload = {
  game_id: string;
  label: string;
  version_edition?: string | null;
  payment_type: PaymentType;
  price_amount?: number | null;
  price_currency?: string | null;
};

export type CabinetUpdatePayload = {
  cabinet_id: string;
  game_id?: string;
  label?: string;
  version_edition?: string | null;
  payment_type?: PaymentType;
  price_amount?: number | null;
  price_currency?: string | null;
};

export type CabinetChangePayload = {
  add: CabinetAddPayload[];
  update: CabinetUpdatePayload[];
  remove: string[];
};

export type CreateVenuePayload = {
  name: string;
  slug?: string;
  address: string;
  city: string;
  region?: string | null;
  country_code: string;
  lat: number;
  lng: number;
  hours_text?: string | null;
  website_url?: string | null;
  notes?: string | null;
  status?: VenueStatus;
  cabinets?: CabinetAddPayload[];
  photos?: VenuePhotoProposalPayload[];
};

export type UpdateVenuePayload = {
  name?: string;
  address?: string;
  city?: string;
  region?: string | null;
  country_code?: string;
  lat?: number;
  lng?: number;
  hours_text?: string | null;
  website_url?: string | null;
  notes?: string | null;
  status?: VenueStatus;
};

export type VenueChangeRequestPayload =
  | CreateVenuePayload
  | UpdateVenuePayload
  | CabinetChangePayload
  | Record<string, Json>;

export type VenueChangeRequest = {
  id: string;
  request_type: ChangeRequestType;
  venue_id: string | null;
  base_revision_id: string | null;
  submitted_by: string | null;
  payload: VenueChangeRequestPayload;
  reason: string;
  status: ChangeRequestStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  client_request_id?: string | null;
  created_at: string;
};

export type VenueRevision = {
  id: string;
  venue_id: string;
  change_request_id: string | null;
  submitted_by: string | null;
  approved_by: string | null;
  action: VenueRevisionAction;
  previous_snapshot: Record<string, Json> | null;
  new_snapshot: Record<string, Json>;
  summary: string;
  created_at: string;
};

export type ForumCategory = {
  id: string;
  slug: string;
  name: string;
  description: string;
  sort_order: number;
  created_at: string;
};

export type ForumThread = {
  id: string;
  category_id: string;
  venue_id: string | null;
  game_id: string | null;
  author_id: string | null;
  title: string;
  body: string;
  is_pinned: boolean;
  is_locked: boolean;
  is_hidden: boolean;
  reply_count: number;
  last_activity_at: string;
  client_request_id?: string | null;
  created_at: string;
  updated_at: string;
};

export type ForumPost = {
  id: string;
  thread_id: string;
  parent_id: string | null;
  author_id: string | null;
  body: string;
  is_hidden: boolean;
  client_request_id?: string | null;
  created_at: string;
  updated_at: string;
};

export type ForumVote = {
  user_id: string;
  target_type: ForumVoteTargetType;
  target_id: string;
  created_at: string;
};

export type ContentFlag = {
  id: string;
  reporter_id: string | null;
  target_type: ContentFlagTargetType;
  target_id: string;
  reason: string;
  status: ContentFlagStatus;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
};

export type Song = {
  id: string;
  game_id: string;
  external_id: string | null;
  title: string;
  artist: string;
  genre: string;
  bpm_text: string | null;
  version_added: string | null;
  release_date: string | null;
  jacket_url: string | null;
  youtube_url: string | null;
  is_locked: boolean;
  is_deleted: boolean;
  created_at: string;
  updated_at: string;
};

export type SongChart = {
  id: string;
  song_id: string;
  chart_type: string;
  difficulty: string;
  level_display: string;
  level_value: number | null;
  note_designer: string | null;
  total_notes: number | null;
  youtube_url: string | null;
};

// -----------------------------------------------------------------------------
// RPC Argument & Return Types
// -----------------------------------------------------------------------------

export type VenueGameAggregate = {
  slug: string;
  name: string;
  short_name: string;
  accent_color: string | null;
  cabinet_count: number;
  working_count: number;
};

export type SearchNearbyVenuesArgs = {
  p_lat: number;
  p_lng: number;
  p_radius_km?: number;
  p_game_slugs?: string[] | null;
  p_status?: VenueStatus | 'all' | null;
  p_verified_only?: boolean;
  p_working_only?: boolean;
  p_query?: string | null;
  p_limit?: number;
  p_offset?: number;
  p_min_cabinets?: number;
};

export type NearbyVenueRow = {
  id: string;
  slug: string;
  name: string;
  address: string;
  city: string;
  region: string | null;
  country_code: string;
  lat: number;
  lng: number;
  status: VenueStatus;
  is_verified: boolean;
  verified_at: string | null;
  last_inventory_confirmed_at: string | null;
  total_cabinet_count: number;
  inventory_status: InventoryStatus;
  distance_km: number;
  games: VenueGameAggregate[];
  open_reports_count: number;
};

export type GetVenuesInBoundsArgs = {
  p_min_lat: number;
  p_min_lng: number;
  p_max_lat: number;
  p_max_lng: number;
  p_game_slugs?: string[] | null;
  p_verified_only?: boolean;
  p_working_only?: boolean;
  p_query?: string | null;
  p_status?: VenueStatus | 'all' | null;
  p_min_cabinets?: number;
  p_limit?: number;
};

export type BoundsVenueRow = {
  id: string;
  slug: string;
  name: string;
  address: string;
  city: string;
  region: string | null;
  country_code: string;
  lat: number;
  lng: number;
  status: VenueStatus;
  is_verified: boolean;
  verified_at: string | null;
  last_inventory_confirmed_at: string | null;
  total_cabinet_count: number;
  inventory_status: InventoryStatus;
  games: VenueGameAggregate[];
  open_reports_count: number;
};

export type BoundsVenueRpcRow = BoundsVenueRow & {
  total_in_bounds?: number;
};

export type PublicVenueDetail = {
  id: string;
  slug: string;
  name: string;
  address: string;
  city: string;
  region: string | null;
  country_code: string;
  lat: number;
  lng: number;
  hours_text: string | null;
  website_url: string | null;
  notes: string | null;
  status: VenueStatus;
  is_verified: boolean;
  verified_at: string | null;
  last_inventory_confirmed_at: string | null;
  total_cabinet_count: number;
  working_cabinet_count: number;
  inventory_status: InventoryStatus;
  open_reports_count: number;
  open_high_severity_reports_count: number;
  updated_at: string;
};

export type PublicVenueCabinetGame = {
  slug: string;
  name: string;
  short_name: string;
  publisher: string;
  accent_color: string | null;
};

export type PublicVenueCabinet = {
  id: string;
  label: string;
  version_edition: string | null;
  payment_type: PaymentType;
  price_amount: number | null;
  price_currency: string | null;
  condition: CabinetCondition;
  condition_note: string | null;
  last_confirmed_at: string | null;
  open_reports_count: number;
  has_high_severity_report: boolean;
  is_working: boolean;
  game: PublicVenueCabinetGame | null;
};

export type PublicVenuePhoto = {
  id: string;
  cabinet_id: string | null;
  media_url: string;
  caption: string | null;
  photo_type: VenuePhotoType;
  is_cover: boolean;
  created_at: string;
};

export type PublicVenueDetailResponse = {
  venue: PublicVenueDetail;
  games: VenueGameAggregate[];
  cabinets: PublicVenueCabinet[];
  photos: PublicVenuePhoto[];
};

export type ConfirmCabinetWorkingArgs = {
  p_cabinet_id: string;
};

export type ApproveVenueChangeRequestArgs = {
  p_request_id: string;
  p_review_note?: string | null;
  p_mark_verified?: boolean;
  p_force_apply?: boolean;
};

export type RejectVenueChangeRequestArgs = {
  p_request_id: string;
  p_review_note: string;
};

export type ModUpdateVenueArgs = {
  p_venue_id: string;
  p_payload: UpdateVenuePayload & { is_verified?: boolean };
  p_summary: string;
};

export type SetVenueVerifiedArgs = {
  p_venue_id: string;
  p_is_verified: boolean;
};

export type RevertVenueRevisionArgs = {
  p_venue_id: string;
  p_revision_id: string;
  p_reason: string;
};

export type SetUserBanArgs = {
  p_target_user_id: string;
  p_is_banned: boolean;
  p_hide_forum_content?: boolean;
};

export type SearchSongsArgs = {
  p_game_slug?: string | null;
  p_query?: string | null;
  p_genre?: string | null;
  p_difficulty?: string | null;
  p_min_level?: number | null;
  p_max_level?: number | null;
  p_version?: string | null;
  p_sort?: SongSortOption;
  p_limit?: number;
  p_offset?: number;
};

export type SongChartAggregate = {
  id: string;
  chart_type: string;
  difficulty: string;
  level_display: string;
  level_value: number | null;
  note_designer: string | null;
  total_notes: number | null;
  youtube_url: string | null;
};

export type SearchSongRow = {
  id: string;
  game_id: string;
  game_slug: string;
  game_name: string;
  external_id: string | null;
  title: string;
  artist: string;
  genre: string;
  bpm_text: string | null;
  version_added: string | null;
  release_date: string | null;
  jacket_url: string | null;
  youtube_url: string | null;
  is_locked: boolean;
  charts: SongChartAggregate[];
  max_level: number | null;
  min_level: number | null;
  total_count: number;
};

// -----------------------------------------------------------------------------
// Supabase-compatible Database Type
// -----------------------------------------------------------------------------

type TableDef<TRow, TInsert = Partial<TRow>, TUpdate = Partial<TRow>> = {
  Row: TRow;
  Insert: TInsert;
  Update: TUpdate;
  Relationships: [];
};

export type Database = {
  public: {
    Tables: {
      profiles: TableDef<
        Profile,
        Pick<Profile, 'id' | 'username'> &
          Partial<Omit<Profile, 'id' | 'username'>>,
        Partial<Omit<Profile, 'id' | 'created_at'>>
      >;
      games: TableDef<
        Game,
        Pick<Game, 'slug' | 'name' | 'short_name' | 'publisher'> &
          Partial<Omit<Game, 'slug' | 'name' | 'short_name' | 'publisher'>>,
        Partial<Omit<Game, 'id' | 'created_at'>>
      >;
      venues: TableDef<
        Venue,
        Pick<Venue, 'slug' | 'name' | 'address' | 'city' | 'country_code' | 'lat' | 'lng'> &
          Partial<Omit<Venue, 'slug' | 'name' | 'address' | 'city' | 'country_code' | 'lat' | 'lng'>>,
        Partial<Omit<Venue, 'id' | 'created_at'>>
      >;
      venue_cabinets: TableDef<
        VenueCabinet,
        Pick<VenueCabinet, 'venue_id' | 'game_id' | 'label'> &
          Partial<Omit<VenueCabinet, 'venue_id' | 'game_id' | 'label'>>,
        Partial<Omit<VenueCabinet, 'id' | 'venue_id' | 'created_at'>>
      >;
      cabinet_confirmations: TableDef<
        CabinetConfirmation,
        Pick<CabinetConfirmation, 'user_id' | 'cabinet_id'> &
          Partial<Pick<CabinetConfirmation, 'last_confirmed_at'>>,
        Partial<Pick<CabinetConfirmation, 'last_confirmed_at'>>
      >;
      problem_reports: TableDef<
        ProblemReport,
        Pick<ProblemReport, 'venue_id' | 'reporter_id' | 'category' | 'title' | 'description'> &
          Partial<Omit<ProblemReport, 'venue_id' | 'reporter_id' | 'category' | 'title' | 'description'>>,
        Partial<Omit<ProblemReport, 'id' | 'venue_id' | 'reporter_id' | 'created_at'>>
      >;
      venue_change_requests: TableDef<
        VenueChangeRequest,
        Pick<VenueChangeRequest, 'request_type' | 'submitted_by' | 'payload' | 'reason'> &
          Partial<Omit<VenueChangeRequest, 'request_type' | 'submitted_by' | 'payload' | 'reason'>>,
        Partial<Omit<VenueChangeRequest, 'id' | 'created_at'>>
      >;
      venue_revisions: TableDef<
        VenueRevision,
        Pick<VenueRevision, 'venue_id' | 'action' | 'new_snapshot' | 'summary'> &
          Partial<Omit<VenueRevision, 'venue_id' | 'action' | 'new_snapshot' | 'summary'>>,
        never
      >;
      forum_categories: TableDef<
        ForumCategory,
        Pick<ForumCategory, 'slug' | 'name'> &
          Partial<Omit<ForumCategory, 'slug' | 'name'>>,
        Partial<Omit<ForumCategory, 'id' | 'created_at'>>
      >;
      forum_threads: TableDef<
        ForumThread,
        Pick<ForumThread, 'category_id' | 'author_id' | 'title' | 'body'> &
          Partial<Omit<ForumThread, 'category_id' | 'author_id' | 'title' | 'body'>>,
        Partial<Omit<ForumThread, 'id' | 'author_id' | 'created_at'>>
      >;
      forum_posts: TableDef<
        ForumPost,
        Pick<ForumPost, 'thread_id' | 'author_id' | 'body'> &
          Partial<Omit<ForumPost, 'thread_id' | 'author_id' | 'body'>>,
        Partial<Omit<ForumPost, 'id' | 'thread_id' | 'author_id' | 'created_at'>>
      >;
      forum_votes: TableDef<
        ForumVote,
        Pick<ForumVote, 'user_id' | 'target_type' | 'target_id'> &
          Partial<Pick<ForumVote, 'created_at'>>,
        never
      >;
      content_flags: TableDef<
        ContentFlag,
        Pick<ContentFlag, 'reporter_id' | 'target_type' | 'target_id' | 'reason'> &
          Partial<Omit<ContentFlag, 'reporter_id' | 'target_type' | 'target_id' | 'reason'>>,
        Partial<Omit<ContentFlag, 'id' | 'reporter_id' | 'created_at'>>
      >;
      songs: TableDef<
        Song,
        Pick<Song, 'game_id' | 'title' | 'artist' | 'genre'> &
          Partial<Omit<Song, 'game_id' | 'title' | 'artist' | 'genre'>>,
        Partial<Omit<Song, 'id' | 'created_at'>>
      >;
      song_charts: TableDef<
        SongChart,
        Pick<SongChart, 'song_id' | 'difficulty' | 'level_display'> &
          Partial<Omit<SongChart, 'song_id' | 'difficulty' | 'level_display'>>,
        Partial<Omit<SongChart, 'id' | 'song_id'>>
      >;
      media_objects: TableDef<
        {
          id: string;
          owner_id: string | null;
          provider: 'cloudflare_r2' | 'supabase_storage';
          bucket: string;
          object_key: string;
          purpose: 'venue_photo' | 'avatar' | 'report_media';
          visibility: 'public' | 'private';
          mime_type: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif';
          expected_byte_size: number;
          byte_size: number | null;
          width: number | null;
          height: number | null;
          orientation: number | null;
          sha256_checksum: string | null;
          exif_stripped: boolean;
          variants: Record<string, string>;
          status: 'pending_upload' | 'processing' | 'ready' | 'failed' | 'pending_delete' | 'deleted';
          deletion_status: 'active' | 'queued' | 'deleted' | 'failed';
          client_request_id: string | null;
          entity_type: 'venue' | 'profile' | 'problem_report' | 'venue_change_request' | null;
          entity_id: string | null;
          upload_expires_at: string;
          finalized_at: string | null;
          deleted_at: string | null;
          failure_code: string | null;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          owner_id?: string | null;
          provider: 'cloudflare_r2' | 'supabase_storage';
          bucket: string;
          object_key: string;
          purpose: 'venue_photo' | 'avatar' | 'report_media';
          visibility: 'public' | 'private';
          mime_type: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif';
          expected_byte_size: number;
          upload_expires_at: string;
          client_request_id?: string | null;
          entity_type?: 'venue' | 'profile' | 'problem_report' | 'venue_change_request' | null;
          entity_id?: string | null;
        }
      >;
      media_deletion_outbox: TableDef<
        {
          id: string;
          media_object_id: string | null;
          provider: 'cloudflare_r2' | 'supabase_storage';
          bucket: string;
          object_key: string;
          reason:
            | 'user_delete'
            | 'mod_delete'
            | 'replace'
            | 'account_delete'
            | 'entity_delete'
            | 'expired_pending'
            | 'failed_processing'
            | 'migration_cleanup';
          status: 'pending' | 'processing' | 'completed' | 'dead_letter';
          attempts: number;
          max_attempts: number;
          next_attempt_at: string;
          lease_expires_at: string | null;
          last_error_code: string | null;
          created_at: string;
          updated_at: string;
        },
        {
          media_object_id?: string | null;
          provider: 'cloudflare_r2' | 'supabase_storage';
          bucket: string;
          object_key: string;
          reason:
            | 'user_delete'
            | 'mod_delete'
            | 'replace'
            | 'account_delete'
            | 'entity_delete'
            | 'expired_pending'
            | 'failed_processing'
            | 'migration_cleanup';
          status?: 'pending' | 'processing' | 'completed' | 'dead_letter';
          last_error_code?: string | null;
        }
      >;
    };
    Views: Record<string, never>;
    Functions: {
      search_nearby_venues: {
        Args: SearchNearbyVenuesArgs;
        Returns: NearbyVenueRow[];
      };
      get_venues_in_bounds: {
        Args: GetVenuesInBoundsArgs;
        Returns: BoundsVenueRpcRow[];
      };
      confirm_cabinet_working: {
        Args: ConfirmCabinetWorkingArgs;
        Returns: string;
      };
      approve_venue_change_request: {
        Args: ApproveVenueChangeRequestArgs;
        Returns: string;
      };
      reject_venue_change_request: {
        Args: RejectVenueChangeRequestArgs;
        Returns: void;
      };
      mod_update_venue: {
        Args: ModUpdateVenueArgs;
        Returns: string;
      };
      set_venue_verified: {
        Args: SetVenueVerifiedArgs;
        Returns: string;
      };
      revert_venue_revision: {
        Args: RevertVenueRevisionArgs;
        Returns: string;
      };
      set_user_ban: {
        Args: SetUserBanArgs;
        Returns: void;
      };
      search_songs: {
        Args: SearchSongsArgs;
        Returns: SearchSongRow[];
      };
      claim_media_deletion_jobs: {
        Args: {
          p_limit: number;
          p_lease_seconds: number;
          p_provider: 'cloudflare_r2' | 'supabase_storage';
          p_allowed_buckets: string[];
        };
        Returns: Database['public']['Tables']['media_deletion_outbox']['Row'][];
      };
      complete_media_deletion_job: {
        Args: {
          p_job_id: string;
          p_succeeded: boolean;
          p_error_code?: string | null;
        };
        Returns: Database['public']['Tables']['media_deletion_outbox']['Row'];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
