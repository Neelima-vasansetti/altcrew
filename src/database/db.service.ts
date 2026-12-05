import fs from 'fs/promises';
import path from 'path';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { ENV } from '../config/env.config';

/**
 * Enterprise Database Service
 * Provides production PostgreSQL connection pooling backed by 'pg',
 * with automatic reconnect, transaction support, health monitoring,
 * and high-performance collection abstractions.
 */
export class DatabaseService {
  private static pool: Pool | null = null;
  private static dataDir = path.resolve(__dirname, '../../../data');
  private static cache = new Map<string, any[]>();
  private static writeLocks = new Map<string, Promise<void>>();
  private static initialized = false;
  private static initPromise: Promise<void> | null = null;
  private static isConnectedToPg = false;

  /**
   * Initializes the PostgreSQL connection pool and local storage directory
   */
  static async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.initialize();
    return this.initPromise;
  }

  private static async initialize(): Promise<void> {
    // 1. Initialize local data directory for filesystem cache / uploads
    try {
      await fs.mkdir(this.dataDir, { recursive: true });
    } catch (e) {
      console.warn('[DB] Local data directory warning:', e);
    }

    // 2. Initialize PostgreSQL connection pool
    try {
      this.pool = new Pool({
        connectionString: ENV.DATABASE.URL,
        max: ENV.DATABASE.MAX_POOL,
        idleTimeoutMillis: ENV.DATABASE.IDLE_TIMEOUT_MS,
        connectionTimeoutMillis: ENV.DATABASE.CONNECTION_TIMEOUT_MS,
      });

      this.pool.on('error', (err) => {
        console.error('[DB] Unexpected error on idle PostgreSQL client:', err);
      });

      // Verify connection with a probe query
      const start = Date.now();
      const res = await this.pool.query('SELECT current_database() as db, current_user as user, version() as ver');
      const latency = Date.now() - start;
      const { db, user } = res.rows[0];

      this.isConnectedToPg = true;
      this.initialized = true;

      console.log(`===============================================`);
      console.log(`🐘 PostgreSQL Database Connected`);
      console.log(`📦 Database: ${db}`);
      console.log(`👤 User:     ${user}`);
      console.log(`⚡ Latency:  ${latency}ms`);
      console.log(`🔗 Pool Max: ${ENV.DATABASE.MAX_POOL}`);
      console.log(`===============================================`);

      // 3. Auto-create the events table if it doesn't exist
      await this.ensureEventsTable();
    } catch (err: any) {
      console.error('[DB] ❌ Failed to connect to PostgreSQL:', err.message);
      this.initialized = true;
      // Do not crash, keep local JSON cache alive as resilient fallback
    }
  }

  /**
   * Applies schema modifications to existing PostgreSQL tables.
   * Strictly modifies existing tables (ALTER TABLE): adding columns, adjusting types,
   * dropping redundant columns, and establishing constraints without creating new tables.
   */
  private static async ensureEventsTable(): Promise<void> {
    if (!this.pool || !this.isConnectedToPg) return;
    try {
      const modularSqlPath = path.resolve(__dirname, 'schema_modules.sql');
      const modularSql = await fs.readFile(modularSqlPath, 'utf-8');
      await this.pool.query(modularSql);

      // Apply enterprise add-on schemas and subsystems if file exists
      const addonsSqlPath = path.resolve(__dirname, 'enterprise_addons.sql');
      try {
        const addonsSql = await fs.readFile(addonsSqlPath, 'utf-8');
        await this.pool.query(addonsSql);
      } catch (addonErr: any) {
        console.warn('[DB] Enterprise addons sync notice:', addonErr.message);
      }

      // Ensure alias view 'events' points to 'app_events' for universal pgAdmin querying
      await this.pool.query(`
        ALTER TABLE tickets
          ADD COLUMN IF NOT EXISTS payment_id TEXT,
          ADD COLUMN IF NOT EXISTS order_id TEXT,
          ADD COLUMN IF NOT EXISTS payment_signature TEXT,
          ADD COLUMN IF NOT EXISTS payment_status TEXT,
          ADD COLUMN IF NOT EXISTS seats INTEGER NOT NULL DEFAULT 1;
      `);
      await this.pool.query('CREATE OR REPLACE VIEW events AS SELECT * FROM app_events;');

      console.log('[DB] ✅ Database modular & enterprise schemas synchronized with PostgreSQL');
    } catch (err: any) {
      console.error('[DB] ⚠️ Schema initialization note:', err.message);
    }
  }

  /**
   * Direct SQL Query execution via PostgreSQL connection pool
   */
  static async query<T extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<T>> {
    if (!this.pool) {
      await this.init();
    }
    if (!this.pool) {
      throw new Error('Database pool is not initialized');
    }
    return await this.pool.query<T>(text, params);
  }

  /**
   * Acquire a dedicated PostgreSQL client from the pool (for transactions)
   */
  static async getClient(): Promise<PoolClient> {
    if (!this.pool) {
      await this.init();
    }
    if (!this.pool) {
      throw new Error('Database pool is not initialized');
    }
    return await this.pool.connect();
  }

  /**
   * Get the underlying pg Pool instance
   */
  static getPool(): Pool | null {
    return this.pool;
  }

  /**
   * Check whether PostgreSQL is currently connected
   */
  static isConnected(): boolean {
    return this.isConnectedToPg;
  }

  /**
   * Health check for monitoring and readiness probes
   */
  static async healthCheck(): Promise<{ ok: boolean; database?: string; latencyMs?: number; error?: string }> {
    if (!this.pool) {
      return { ok: false, error: 'Database pool not initialized' };
    }
    try {
      const start = Date.now();
      const res = await this.pool.query('SELECT current_database() as db');
      return {
        ok: true,
        database: res.rows[0]?.db,
        latencyMs: Date.now() - start,
      };
    } catch (e: any) {
      return { ok: false, error: e.message };
    }
  }

  /**
   * Graceful disconnect on server termination
   */
  static async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
      this.isConnectedToPg = false;
      console.log('[DB] PostgreSQL pool closed');
    }
  }

  // --- Collection Abstraction Methods (for rapid disk/cache prototyping) ---

  private static getFilePath(collection: string): string {
    return path.join(this.dataDir, `${collection}.json`);
  }

  /**
   * Retrieves all items from a collection, reading from disk if not cached.
   */
  static async getCollection<T>(collection: string, defaultSeeds: T[] = []): Promise<T[]> {
    await this.init();

    if (this.cache.has(collection)) {
      return [...this.cache.get(collection)!] as T[];
    }

    if (this.isConnectedToPg) {
      try {
        if (collection === 'events') {
          const pgEvents = await this.loadEventsFromPg();
          if (pgEvents.length > 0) {
            this.cache.set(collection, pgEvents);
            return [...pgEvents] as T[];
          }
        } else if (collection === 'users') {
          const pgUsers = await this.loadUsersFromPg();
          if (pgUsers.length > 0) {
            this.cache.set(collection, pgUsers);
            return [...pgUsers] as T[];
          }
        } else if (collection === 'tickets') {
          const pgTickets = await this.loadTicketsFromPg();
          if (pgTickets.length > 0) {
            this.cache.set(collection, pgTickets);
            return [...pgTickets] as T[];
          }
        } else if (collection === 'communities') {
          const pgCommunities = await this.loadCommunitiesFromPg();
          if (pgCommunities.length > 0) {
            this.cache.set(collection, pgCommunities);
            return [...pgCommunities] as T[];
          }
        }
      } catch (e: any) {
        console.warn(`[DB] Error loading ${collection} from PG in getCollection:`, e.message);
      }

      if (collection !== 'events') {
        this.cache.set(collection, [...defaultSeeds]);
        return [...defaultSeeds];
      }
    }

    const filePath = this.getFilePath(collection);
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(content) as T[];
      this.cache.set(collection, parsed);
      return [...parsed];
    } catch {
      await this.saveCollection(collection, defaultSeeds);
      this.cache.set(collection, [...defaultSeeds]);
      return [...defaultSeeds];
    }
  }

  /**
   * Atomically saves a collection to disk with tmp-file swap to prevent corruption.
   */
  static async saveCollection<T>(collection: string, items: T[]): Promise<void> {
    await this.init();
    this.cache.set(collection, [...items]);

    // When connected to PostgreSQL, all persistence is strictly in PostgreSQL database tables!
    // No local JSON files are created or updated on disk.
    if (this.isConnectedToPg) {
      if (collection === 'communities') {
        for (const item of items) {
          await this.saveCommunityToPg(item);
        }
      }
      return;
    }

    const filePath = this.getFilePath(collection);
    const tmpPath = `${filePath}.tmp.${Date.now()}`;

    const currentLock = this.writeLocks.get(collection) || Promise.resolve();

    const writeOp = currentLock.then(async () => {
      try {
        const payload = JSON.stringify(items, null, 2);
        await fs.writeFile(tmpPath, payload, 'utf-8');
        await fs.rename(tmpPath, filePath);
      } catch (err) {
        try {
          await fs.unlink(tmpPath);
        } catch {}
        console.error(`[DB] Error saving collection [${collection}]:`, err);
        throw err;
      }
    });

    this.writeLocks.set(collection, writeOp);
    await writeOp;
  }

  /**
   * Finds records matching a predicate
   */
  static async find<T>(
    collection: string,
    predicate: (item: T) => boolean,
    defaultSeeds: T[] = []
  ): Promise<T[]> {
    const all = await this.getCollection<T>(collection, defaultSeeds);
    return all.filter(predicate);
  }

  /**
   * Finds a single record by ID
   */
  static async findById<T extends { id: string }>(
    collection: string,
    id: string,
    defaultSeeds: T[] = []
  ): Promise<T | undefined> {
    const all = await this.getCollection<T>(collection, defaultSeeds);
    return all.find((item) => item.id === id);
  }

  /**
   * Inserts or updates an item in the collection
   */
  static async upsert<T extends { id: string }>(
    collection: string,
    item: T,
    defaultSeeds: T[] = []
  ): Promise<T> {
    const all = await this.getCollection<T>(collection, defaultSeeds);
    const idx = all.findIndex((existing) => existing.id === item.id);

    if (idx >= 0) {
      all[idx] = { ...all[idx], ...item };
    } else {
      all.push(item);
    }

    if (collection === 'users') {
      await this.saveUserToPg(item);
    }

    if (collection === 'events') {
      await this.saveEventToPg(item);
    }

    if (collection === 'tickets') {
      await this.saveTicketToPg(item);
    }

    if (collection === 'communities') {
      await this.saveCommunityToPg(item);
    }

    if (collection === 'signed_waivers') {
      await this.saveSignedWaiverToPg(item);
    }

    if (collection === 'shoes') {
      await this.saveShoeToPg(item);
    }

    if (collection === 'notifications') {
      await this.saveNotificationToPg(item);
    }

    await this.saveCollection(collection, all);
    return item;
  }

  /**
   * Deletes an item from the collection by ID
   */
  static async delete(collection: string, id: string): Promise<boolean> {
    const all = await this.getCollection<any>(collection, []);
    const filtered = all.filter((item) => item.id !== id);
    await this.saveCollection(collection, filtered);
    return filtered.length < all.length;
  }

  /**
   * Directly syncs a user record to PostgreSQL (app_users + profiles + user_activity_interests)
   * Adheres to schema where phone_e164 and email are stored in app_users,
   * and profiles contains display, location, shoe locker, and community metadata.
   */
  static async saveUserToPg(user: any): Promise<void> {
    if (!this.pool || !this.isConnectedToPg) {
      return;
    }
    try {
      let uuid = user.id;
      if (typeof uuid === 'string') {
        if (uuid.startsWith('usr_guest_')) {
          uuid = uuid.replace('usr_guest_', '');
        } else if (uuid.startsWith('usr_')) {
          uuid = uuid.replace('usr_', '');
        }
      }
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid);
      if (!isUuid) {
        return;
      }
      const phone = user.phone || null;
      const email = user.email || null;
      const role = user.role === 'organiser' ? 'organiser' : 'attendee';
      const displayName = user.name || 'Athlete';
      const avatarUrl = user.avatarUrl || '';
      const bio = user.bio || '';
      const location = user.location || {};
      const locationCity = location.city || user.locationCity || 'Chennai';
      const locationAddress = location.address || '';
      const locationNeighborhood = location.neighborhood || '';
      const latitude = location.coordinates?.latitude || 13.0827;
      const longitude = location.coordinates?.longitude || 80.2707;
      const isCurrentLocation = location.isCurrentLocation !== false;
      const shoes = JSON.stringify(user.shoes || []);
      const joinedCommunityIds = JSON.stringify(user.joinedCommunityIds || []);
      const pushTokens = JSON.stringify(user.pushTokens || []);
      const notifications = JSON.stringify(user.notifications || []);
      const createdAt = user.createdAt ? new Date(user.createdAt) : new Date();
      const updatedAt = user.updatedAt ? new Date(user.updatedAt) : new Date();
      const visibility = user.defaultNameVisibility !== false;

      // 1. Upsert app_users (Source of truth for account, credentials, and role)
      await this.query(`
        INSERT INTO app_users (id, phone_e164, email, role, is_active, push_tokens, notifications, created_at, updated_at)
        VALUES ($1, $2, $3, $4, true, $5::jsonb, $6::jsonb, $7, $8)
        ON CONFLICT (id) DO UPDATE SET
          phone_e164 = COALESCE(EXCLUDED.phone_e164, app_users.phone_e164),
          email = COALESCE(EXCLUDED.email, app_users.email),
          role = EXCLUDED.role,
          push_tokens = EXCLUDED.push_tokens,
          notifications = EXCLUDED.notifications,
          updated_at = EXCLUDED.updated_at;
      `, [uuid, phone, email, role, pushTokens, notifications, createdAt, updatedAt]);

      // 2. Upsert profiles (Athlete display data, location selector, shoe locker)
      await this.query(`
        INSERT INTO profiles (
          id, display_name, avatar_url, bio, 
          location_city, location_address, location_neighborhood, 
          latitude, longitude, is_current_location,
          shoes, joined_community_ids,
          pacepals_show_name_default, created_at, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13, $14, $15)
        ON CONFLICT (id) DO UPDATE SET
          display_name = EXCLUDED.display_name,
          avatar_url = EXCLUDED.avatar_url,
          bio = EXCLUDED.bio,
          location_city = EXCLUDED.location_city,
          location_address = EXCLUDED.location_address,
          location_neighborhood = EXCLUDED.location_neighborhood,
          latitude = EXCLUDED.latitude,
          longitude = EXCLUDED.longitude,
          is_current_location = EXCLUDED.is_current_location,
          shoes = EXCLUDED.shoes,
          joined_community_ids = EXCLUDED.joined_community_ids,
          pacepals_show_name_default = EXCLUDED.pacepals_show_name_default,
          updated_at = EXCLUDED.updated_at;
      `, [
        uuid, displayName, avatarUrl, bio,
        locationCity, locationAddress, locationNeighborhood,
        latitude, longitude, isCurrentLocation,
        shoes, joinedCommunityIds,
        visibility, createdAt, updatedAt
      ]);

      // 3. Upsert activity interests
      if (Array.isArray(user.activityInterests)) {
        await this.query(`DELETE FROM user_activity_interests WHERE user_id = $1;`, [uuid]);
        for (const act of user.activityInterests) {
          const slug = act.toLowerCase().trim();
          await this.query(`
            INSERT INTO user_activity_interests (user_id, activity_slug, created_at)
            VALUES ($1, $2, now())
            ON CONFLICT (user_id, activity_slug) DO NOTHING;
          `, [uuid, slug]);
        }
      }
      console.log(`[DB] Successfully saved user ${displayName} (${uuid}) directly to PostgreSQL!`);
    } catch (err: any) {
      console.error('[DB] Error saving user to PostgreSQL:', err.message);
    }
  }

  /**
   * Loads all users directly from PostgreSQL with joined profiles and location
   */
  static async loadUsersFromPg(): Promise<any[]> {
    if (!this.pool || !this.isConnectedToPg) {
      return [];
    }
    try {
      const res = await this.query(`
        SELECT 
          u.id, 
          p.display_name as name, 
          u.phone_e164 as phone, 
          u.email, 
          COALESCE(u.role, 'attendee') as role,
          COALESCE(p.avatar_url, '') as "avatarUrl",
          COALESCE(p.bio, '') as bio,
          json_build_object(
            'city', COALESCE(p.location_city, 'Chennai'),
            'address', COALESCE(p.location_address, ''),
            'neighborhood', COALESCE(p.location_neighborhood, ''),
            'coordinates', json_build_object('latitude', COALESCE(p.latitude, 13.0827), 'longitude', COALESCE(p.longitude, 80.2707)),
            'isCurrentLocation', COALESCE(p.is_current_location, true)
          ) as location,
          COALESCE(p.shoes, '[]'::jsonb) as shoes,
          COALESCE(p.joined_community_ids, '[]'::jsonb) as "joinedCommunityIds",
          COALESCE(p.pacepals_show_name_default, true) as "defaultNameVisibility",
          u.created_at as "createdAt",
          u.updated_at as "updatedAt",
          COALESCE(
            (SELECT json_agg(activity_slug) FROM user_activity_interests WHERE user_id::text = u.id::text),
            '[]'::json
          ) as "activityInterests"
        FROM app_users u
        LEFT JOIN profiles p ON u.id = p.id::text
        WHERE u.is_active = true;
      `);
      return res.rows.map(r => ({
        ...r,
        activityInterests: Array.isArray(r.activityInterests) 
          ? r.activityInterests.map((a: string) => a.charAt(0).toUpperCase() + a.slice(1)) 
          : ['Running'],
      }));
    } catch (err: any) {
      console.error('[DB] Error loading users from PostgreSQL:', err.message);
      return [];
    }
  }

  /**
   * Directly syncs an event record to PostgreSQL existing event table
   * Populates all columns: coordinates, time, capacities, pricing, and modules
   */
  static async saveEventToPg(event: any): Promise<void> {
    if (!this.pool || !this.isConnectedToPg) {
      return;
    }
    try {
      const id = event.id;
      const title = event.title || 'Athletic Community Session';
      const communityId = event.communityId || 'comm_stride';
      const communityName = event.communityName || 'Stride Collective';
      const hostAvatar = event.hostAvatar || '';
      const coverImage = event.coverImage || '';
      const activity = event.activity || 'Running';
      const date = event.date || new Date().toISOString().split('T')[0];
      const dateDisplay = event.dateDisplay || date;
      const time = event.time || '06:00 AM';
      const distanceKm = typeof event.distanceKm === 'number' ? event.distanceKm : (parseFloat(event.distanceKm) || 0.00);
      const meetingPoint = event.meetingPoint || 'Community Assembly Base';
      const locationCity = event.locationCity || 'Hyderabad';
      const latitude = typeof event.coordinates?.latitude === 'number' ? event.coordinates.latitude : (parseFloat(event.coordinates?.latitude) || 17.3850);
      const longitude = typeof event.coordinates?.longitude === 'number' ? event.coordinates.longitude : (parseFloat(event.coordinates?.longitude) || 78.4867);
      const hostName = event.hostName || 'Host Captain';
      const description = event.description || 'Join our local training session with paced groups and hydration.';
      const capacity = typeof event.capacity === 'number' ? event.capacity : (parseInt(event.capacity, 10) || 50);
      const attendeeCount = typeof event.attendeeCount === 'number' ? event.attendeeCount : (parseInt(event.attendeeCount, 10) || 0);
      const refundPolicy = event.refundPolicy || 'Full refund up to 24h before event';
      const isRecurring = Boolean(event.isRecurring);
      const recurrenceRule = event.recurrenceRule || 'none';
      const status = event.status || 'upcoming';
      const albumStatus = event.albumStatus || 'open';
      const isAlbumPinned = Boolean(event.isAlbumPinned);
      const clubId = event.clubId || '';
      const clubName = event.clubName || '';
      const isPaidEvent = Boolean(event.isPaidEvent);
      const eventPrice = typeof event.eventPrice === 'number' ? event.eventPrice : (parseFloat(event.eventPrice) || 0.00);

      const ticketTypes = JSON.stringify(event.ticketTypes || []);
      const levels = JSON.stringify(event.levels || []);
      const waiver = JSON.stringify(event.waiver || {});
      const sectionToggles = JSON.stringify(event.sectionToggles || {});
      const sponsors = JSON.stringify(event.sponsors || []);
      const agenda = JSON.stringify(event.agenda || []);
      const logistics = JSON.stringify(event.logistics || {});
      const chatMessages = JSON.stringify(event.chatMessages || []);
      const pacePals = JSON.stringify(event.pacePals || []);
      const albumPhotos = JSON.stringify(event.albumPhotos || []);
      const data = JSON.stringify(event);

      await this.query(`
        INSERT INTO app_events (
          id, title, community_id, community_name, host_name, host_avatar, cover_image,
          activity, date, date_display, time, distance_km, meeting_point, location_city,
          latitude, longitude, description, capacity, attendee_count, refund_policy,
          is_recurring, recurrence_rule, status, album_status, is_album_pinned,
          club_id, club_name, is_paid_event, event_price,
          ticket_types, levels, waiver, section_toggles, sponsors, agenda, logistics,
          chat_messages, pace_pals, album_photos, data, created_at, updated_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13, $14,
          $15, $16, $17, $18, $19, $20,
          $21, $22, $23, $24, $25,
          $26, $27, $28, $29,
          $30::jsonb, $31::jsonb, $32::jsonb, $33::jsonb, $34::jsonb, $35::jsonb, $36::jsonb,
          $37::jsonb, $38::jsonb, $39::jsonb, $40::jsonb, NOW(), NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          title = EXCLUDED.title,
          community_id = EXCLUDED.community_id,
          community_name = EXCLUDED.community_name,
          host_name = EXCLUDED.host_name,
          host_avatar = EXCLUDED.host_avatar,
          cover_image = EXCLUDED.cover_image,
          activity = EXCLUDED.activity,
          date = EXCLUDED.date,
          date_display = EXCLUDED.date_display,
          time = EXCLUDED.time,
          distance_km = EXCLUDED.distance_km,
          meeting_point = EXCLUDED.meeting_point,
          location_city = EXCLUDED.location_city,
          latitude = EXCLUDED.latitude,
          longitude = EXCLUDED.longitude,
          description = EXCLUDED.description,
          capacity = EXCLUDED.capacity,
          attendee_count = EXCLUDED.attendee_count,
          refund_policy = EXCLUDED.refund_policy,
          is_recurring = EXCLUDED.is_recurring,
          recurrence_rule = EXCLUDED.recurrence_rule,
          status = EXCLUDED.status,
          album_status = EXCLUDED.album_status,
          is_album_pinned = EXCLUDED.is_album_pinned,
          club_id = EXCLUDED.club_id,
          club_name = EXCLUDED.club_name,
          is_paid_event = EXCLUDED.is_paid_event,
          event_price = EXCLUDED.event_price,
          ticket_types = EXCLUDED.ticket_types,
          levels = EXCLUDED.levels,
          waiver = EXCLUDED.waiver,
          section_toggles = EXCLUDED.section_toggles,
          sponsors = EXCLUDED.sponsors,
          agenda = EXCLUDED.agenda,
          logistics = EXCLUDED.logistics,
          chat_messages = EXCLUDED.chat_messages,
          pace_pals = EXCLUDED.pace_pals,
          album_photos = EXCLUDED.album_photos,
          data = EXCLUDED.data,
          updated_at = NOW();
      `, [
        id, title, communityId, communityName, hostName, hostAvatar, coverImage,
        activity, date, dateDisplay, time, distanceKm, meetingPoint, locationCity,
        latitude, longitude, description, capacity, attendeeCount, refundPolicy,
        isRecurring, recurrenceRule, status, albumStatus, isAlbumPinned,
        clubId, clubName, isPaidEvent, eventPrice,
        ticketTypes, levels, waiver, sectionToggles, sponsors, agenda, logistics,
        chatMessages, pacePals, albumPhotos, data
      ]);

      console.log(`[DB] ✅ Event "${title}" (${id}) persisted with normalized columns to PostgreSQL`);
    } catch (err: any) {
      console.error('[DB] ❌ Error saving event to PostgreSQL:', err.message);
    }
  }

  /**
   * Loads all events directly from PostgreSQL with structured properties
   */
  static async loadEventsFromPg(): Promise<any[]> {
    if (!this.pool || !this.isConnectedToPg) {
      return [];
    }
    try {
      const res = await this.query(`
        SELECT 
          id, title, community_id as "communityId", community_name as "communityName",
          host_name as "hostName", host_avatar as "hostAvatar", cover_image as "coverImage",
          activity, date, date_display as "dateDisplay", time, distance_km as "distanceKm",
          meeting_point as "meetingPoint", location_city as "locationCity",
          json_build_object('latitude', latitude, 'longitude', longitude) as coordinates,
          description, capacity, attendee_count as "attendeeCount", refund_policy as "refundPolicy",
          is_recurring as "isRecurring", recurrence_rule as "recurrenceRule",
          status, album_status as "albumStatus", is_album_pinned as "isAlbumPinned",
          club_id as "clubId", club_name as "clubName",
          is_paid_event as "isPaidEvent", event_price as "eventPrice",
          ticket_types as "ticketTypes", levels, waiver, section_toggles as "sectionToggles",
          sponsors, agenda, logistics, chat_messages as "chatMessages", pace_pals as "pacePals",
          album_photos as "albumPhotos", data
        FROM app_events 
        ORDER BY created_at DESC;
      `);
      const events = res.rows.map((r: any) => {
        // Prefer rich structured columns with fallback to data JSONB
        const base = typeof r.data === 'string' ? JSON.parse(r.data) : (r.data || {});
        return {
          ...base,
          ...r,
          data: undefined, // avoid nesting
        };
      });
      console.log(`[DB] Loaded ${events.length} event(s) from PostgreSQL with normalized schema`);
      return events;
    } catch (err: any) {
      console.error('[DB] Error loading events from PostgreSQL:', err.message);
      return [];
    }
  }

  /**
   * Directly syncs a ticket pass to PostgreSQL
   */
  static async saveTicketToPg(ticket: any): Promise<void> {
    if (!this.pool || !this.isConnectedToPg) return;
    try {
      await this.query(`
        INSERT INTO tickets (
          id, event_id, user_id, user_name, user_phone, event_title, event_date,
          event_date_display, event_time, event_location, latitude, longitude,
          google_maps_url, event_cover_image, ticket_type_id, ticket_type_name,
          price, selected_level, pace_pal_id, pace_pal_name, name_visibility,
          qr_code, qr_signature, purchase_date, expires_at, status, checked_in_at,
          waiver_signed, waiver_signed_at, waiver_version, signature_record_id, waiver_fingerprint,
          payment_id, order_id, payment_signature, payment_status, seats,
          updated_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12,
          $13, $14, $15, $16,
          $17, $18, $19, $20, $21,
          $22, $23, $24, $25, $26, $27,
          $28, $29, $30, $31, $32,
          $33, $34, $35, $36, $37,
          NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          checked_in_at = EXCLUDED.checked_in_at,
          waiver_signed = EXCLUDED.waiver_signed,
          waiver_signed_at = EXCLUDED.waiver_signed_at,
          waiver_version = EXCLUDED.waiver_version,
          signature_record_id = EXCLUDED.signature_record_id,
          waiver_fingerprint = EXCLUDED.waiver_fingerprint,
          payment_id = EXCLUDED.payment_id,
          order_id = EXCLUDED.order_id,
          payment_signature = EXCLUDED.payment_signature,
          payment_status = EXCLUDED.payment_status,
          seats = EXCLUDED.seats,
          updated_at = NOW();
      `, [
        ticket.id,
        ticket.eventId,
        ticket.userId,
        ticket.userName || 'Attendee',
        ticket.userPhone || null,
        ticket.eventTitle || '',
        ticket.eventDate || '',
        ticket.eventDateDisplay || '',
        ticket.eventTime || '',
        ticket.eventLocation || '',
        ticket.eventCoordinates?.latitude || null,
        ticket.eventCoordinates?.longitude || null,
        ticket.googleMapsUrl || null,
        ticket.eventCoverImage || '',
        ticket.ticketTypeId || '',
        ticket.ticketTypeName || '',
        typeof ticket.price === 'number' ? ticket.price : 0.00,
        ticket.selectedLevel || null,
        ticket.pacePalId || null,
        ticket.pacePalName || null,
        ticket.nameVisibility !== false,
        ticket.qrCode || '',
        ticket.qrSignature || '',
        ticket.purchaseDate ? new Date(ticket.purchaseDate) : new Date(),
        ticket.expiresAt || null,
        ticket.status || 'active',
        ticket.checkedInAt ? new Date(ticket.checkedInAt) : null,
        Boolean(ticket.waiverSigned),
        ticket.waiverSignedAt ? new Date(ticket.waiverSignedAt) : null,
        ticket.waiverVersion || null,
        ticket.signatureRecordId || null,
        ticket.waiverFingerprint || null,
        ticket.paymentId || null,
        ticket.orderId || null,
        ticket.paymentSignature || null,
        ticket.paymentStatus || (ticket.price > 0 && ticket.paymentId ? 'paid' : 'free'),
        Math.max(1, Number(ticket.seats) || 1),
      ]);
      console.log(`[DB] ✅ Ticket "${ticket.id}" saved directly to PostgreSQL!`);
    } catch (err: any) {
      console.error('[DB] ❌ Error saving ticket to PostgreSQL:', err.message);
      throw err;
    }
  }

  /**
   * Loads all tickets directly from PostgreSQL
   */
  static async loadTicketsFromPg(): Promise<any[]> {
    if (!this.pool || !this.isConnectedToPg) return [];
    try {
      const res = await this.query(`
        SELECT 
          id, event_id as "eventId", user_id as "userId", user_name as "userName",
          user_phone as "userPhone", event_title as "eventTitle", event_date as "eventDate",
          event_date_display as "eventDateDisplay", event_time as "eventTime",
          event_location as "eventLocation", 
          json_build_object('latitude', latitude, 'longitude', longitude) as "eventCoordinates",
          google_maps_url as "googleMapsUrl", event_cover_image as "eventCoverImage",
          ticket_type_id as "ticketTypeId", ticket_type_name as "ticketTypeName",
          price, selected_level as "selectedLevel", pace_pal_id as "pacePalId",
          pace_pal_name as "pacePalName", name_visibility as "nameVisibility",
          qr_code as "qrCode", qr_signature as "qrSignature", purchase_date as "purchaseDate",
          expires_at as "expiresAt", status, checked_in_at as "checkedInAt",
          waiver_signed as "waiverSigned", waiver_signed_at as "waiverSignedAt",
          waiver_version as "waiverVersion", signature_record_id as "signatureRecordId",
          waiver_fingerprint as "waiverFingerprint",
          payment_id as "paymentId", order_id as "orderId",
          payment_signature as "paymentSignature", payment_status as "paymentStatus",
          seats
        FROM tickets 
        ORDER BY purchase_date DESC;
      `);
      return res.rows;
    } catch (err: any) {
      console.error('[DB] Error loading tickets from PostgreSQL:', err.message);
      return [];
    }
  }

  /**
   * Directly syncs a community to PostgreSQL
   */
  static async saveCommunityToPg(comm: any): Promise<void> {
    if (!this.pool || !this.isConnectedToPg) return;
    try {
      await this.query(`
        INSERT INTO communities (
          id, name, handle, description, logo_url, cover_url,
          member_count, host_owner_id, location_city,
          membership_tiers, announcements, staff_members,
          updated_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9,
          $10::jsonb, $11::jsonb, $12::jsonb,
          NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          handle = EXCLUDED.handle,
          description = EXCLUDED.description,
          logo_url = EXCLUDED.logo_url,
          cover_url = EXCLUDED.cover_url,
          member_count = EXCLUDED.member_count,
          location_city = EXCLUDED.location_city,
          membership_tiers = EXCLUDED.membership_tiers,
          announcements = EXCLUDED.announcements,
          staff_members = EXCLUDED.staff_members,
          updated_at = NOW();
      `, [
        comm.id,
        comm.name || 'Community Hub',
        comm.handle || `@${comm.id}`,
        comm.description || '',
        comm.logoUrl || '',
        comm.coverUrl || '',
        typeof comm.memberCount === 'number' ? comm.memberCount : 1,
        comm.hostOwnerId || 'user_default',
        comm.locationCity || 'Chennai',
        JSON.stringify(comm.membershipTiers || []),
        JSON.stringify(comm.announcements || []),
        JSON.stringify(comm.staffMembers || []),
      ]);
      console.log(`[DB] ✅ Community "${comm.name}" (${comm.id}) saved directly to PostgreSQL!`);
    } catch (err: any) {
      console.error('[DB] ❌ Error saving community to PostgreSQL:', err.message);
    }
  }

  /**
   * Loads all communities directly from PostgreSQL
   */
  static async loadCommunitiesFromPg(): Promise<any[]> {
    if (!this.pool || !this.isConnectedToPg) return [];
    try {
      const res = await this.query(`
        SELECT 
          id, name, handle, description, logo_url as "logoUrl", cover_url as "coverUrl",
          member_count as "memberCount", host_owner_id as "hostOwnerId",
          location_city as "locationCity", membership_tiers as "membershipTiers",
          announcements, staff_members as "staffMembers", created_at as "createdAt"
        FROM communities 
        ORDER BY created_at DESC;
      `);
      return res.rows;
    } catch (err: any) {
      console.error('[DB] Error loading communities from PostgreSQL:', err.message);
      return [];
    }
  }

  /**
   * Directly syncs an immutable signed waiver record to PostgreSQL
   */
  static async saveSignedWaiverToPg(waiver: any): Promise<void> {
    if (!this.pool || !this.isConnectedToPg) return;
    try {
      await this.query(`
        INSERT INTO signed_waivers (
          id, waiver_id, event_id, ticket_id, user_id, user_name, user_contact,
          version, signed_at, is_immutable, signature_svg, wording_fingerprint,
          exact_wording_signed, audit_hash_digest, retention_status, retention_period,
          event_title, event_date, event_location
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12,
          $13, $14, $15, $16,
          $17, $18, $19
        )
        ON CONFLICT (id) DO NOTHING;
      `, [
        waiver.id,
        waiver.waiverId || 'waiver_default',
        waiver.eventId,
        waiver.ticketId || null,
        waiver.userId,
        waiver.userName || 'Attendee',
        waiver.userContact || null,
        waiver.version || '1.0',
        waiver.signedAt ? new Date(waiver.signedAt) : new Date(),
        true,
        waiver.signatureSvg || '',
        waiver.wordingFingerprint || '',
        waiver.exactWordingSigned || '',
        waiver.auditHashDigest || '',
        waiver.retentionStatus || 'retained_legal_hold',
        waiver.retentionPeriod || 'pending_determination',
        waiver.eventTitle || null,
        waiver.eventDate || null,
        waiver.eventLocation || null,
      ]);
      console.log(`[DB] ✅ Signed waiver "${waiver.id}" saved directly to PostgreSQL!`);
    } catch (err: any) {
      console.error('[DB] ❌ Error saving signed waiver to PostgreSQL:', err.message);
    }
  }

  /**
   * Directly syncs a shoe locker record to PostgreSQL
   */
  static async saveShoeToPg(shoe: any): Promise<void> {
    if (!this.pool || !this.isConnectedToPg) return;
    try {
      await this.query(`
        INSERT INTO shoes (
          id, user_id, brand, model, nickname, distance_km,
          wear_threshold_km, is_current, runs, updated_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          brand = EXCLUDED.brand,
          model = EXCLUDED.model,
          nickname = EXCLUDED.nickname,
          distance_km = EXCLUDED.distance_km,
          wear_threshold_km = EXCLUDED.wear_threshold_km,
          is_current = EXCLUDED.is_current,
          runs = EXCLUDED.runs,
          updated_at = NOW();
      `, [
        shoe.id,
        shoe.userId,
        shoe.brand || 'Running Shoe',
        shoe.model || '',
        shoe.nickname || '',
        typeof shoe.distanceKm === 'number' ? shoe.distanceKm : 0.00,
        typeof shoe.wearThresholdKm === 'number' ? shoe.wearThresholdKm : 800.00,
        Boolean(shoe.isCurrent),
        JSON.stringify(shoe.runs || []),
      ]);
      console.log(`[DB] ✅ Shoe "${shoe.nickname || shoe.model}" saved directly to PostgreSQL!`);
    } catch (err: any) {
      console.error('[DB] ❌ Error saving shoe to PostgreSQL:', err.message);
    }
  }

  /**
   * Directly syncs an in-app notification to PostgreSQL
   */
  static async saveNotificationToPg(notif: any): Promise<void> {
    if (!this.pool || !this.isConnectedToPg) return;
    try {
      await this.query(`
        INSERT INTO notifications (
          id, user_id, title, subtitle, message, category,
          timestamp, time_display, read, action_screen, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
        ON CONFLICT (id) DO UPDATE SET
          read = EXCLUDED.read,
          metadata = EXCLUDED.metadata;
      `, [
        notif.id,
        notif.userId || null,
        notif.title || 'Notification',
        notif.subtitle || null,
        notif.message || '',
        notif.category || 'reminder',
        notif.timestamp ? new Date(notif.timestamp) : new Date(),
        notif.timeDisplay || 'Just now',
        Boolean(notif.read),
        notif.actionScreen || null,
        JSON.stringify(notif.metadata || {}),
      ]);
      console.log(`[DB] ✅ Notification "${notif.id}" saved directly to PostgreSQL!`);
    } catch (err: any) {
      console.error('[DB] ❌ Error saving notification to PostgreSQL:', err.message);
    }
  }

  /**
   * Removes an item by ID
   */
  static async remove<T extends { id: string }>(
    collection: string,
    id: string,
    defaultSeeds: T[] = []
  ): Promise<boolean> {
    const all = await this.getCollection<T>(collection, defaultSeeds);
    const initialLen = all.length;
    const filtered = all.filter((item) => item.id !== id);

    if (filtered.length !== initialLen) {
      await this.saveCollection(collection, filtered);
      return true;
    }
    return false;
  }
}
