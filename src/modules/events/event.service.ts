import {
  AltEventRecord,
  CreateChatMessageDto,
  CreateEventDto,
  EventChatMessageRecord,
  EventFilterQueryDto,
} from './event.types';
import { UserRecord } from '../auth/auth.types';
import { DatabaseService } from '../../database/db.service';

export class EventService {
  private static events = new Map<string, AltEventRecord>();
  private static chats = new Map<string, EventChatMessageRecord[]>(); // eventId -> messages

  static {
    this.seedDefaultEvents();
  }

  /**
   * Calculates the great-circle distance between two GPS coordinates using the Haversine formula.
   */
  static calculateHaversineDistanceKm(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number
  ): number {
    const R = 6371; // Earth's mean radius in km
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return parseFloat((R * c).toFixed(1));
  }

  /**
   * Discovers and searches events.
   * STRICT SECURITY & ETHICS INVARIANT:
   * Always sort events CLOSEST-FIRST. Never sort by advertiser revenue or clickbait algorithms.
   */
  static async getEvents(filters?: EventFilterQueryDto): Promise<AltEventRecord[]> {
    let list = Array.from(this.events.values());

    // 1. Recalculate dynamic distance if user GPS coordinates are provided
    if (filters?.userLat !== undefined && filters?.userLng !== undefined) {
      list = list.map(evt => ({
        ...evt,
        distanceKm: this.calculateHaversineDistanceKm(
          filters.userLat!,
          filters.userLng!,
          evt.coordinates.latitude,
          evt.coordinates.longitude
        ),
      }));
    }

    // 2. Filter by Activity
    if (filters?.activity && filters.activity.toLowerCase() !== 'all') {
      list = list.filter(
        e => e.activity.toLowerCase() === filters.activity?.toLowerCase()
      );
    }

    // 3. Filter by Maximum Distance (bypass when keyword search is active or filter is 999)
    if (filters?.maxDistanceKm && !filters?.search && filters.maxDistanceKm < 999) {
      list = list.filter(e => e.distanceKm <= filters.maxDistanceKm!);
    }

    // 4. Filter by Level
    if (filters?.level && filters.level.toLowerCase() !== 'all') {
      list = list.filter(e =>
        e.levels.some(l => l.name.toLowerCase() === filters.level?.toLowerCase())
      );
    }

    // 5. Filter by Date
    if (filters?.dateFilter && filters.dateFilter !== 'all') {
      const today = new Date().toISOString().split('T')[0];
      const tomorrowDate = new Date();
      tomorrowDate.setDate(tomorrowDate.getDate() + 1);
      const tomorrow = tomorrowDate.toISOString().split('T')[0];

      if (filters.dateFilter === 'today') {
        list = list.filter(e => e.date === today);
      } else if (filters.dateFilter === 'tomorrow') {
        list = list.filter(e => e.date === tomorrow);
      } else if (filters.dateFilter === 'weekend') {
        list = list.filter(e => {
          const day = new Date(e.date).getDay();
          return day === 0 || day === 6; // Sunday or Saturday
        });
      }
    }

    // 6. Filter by City (Supports 'all', 'all cities', 'pan-india' to show all events across states)
    if (
      filters?.city &&
      filters.city.toLowerCase().trim() !== 'all' &&
      filters.city.toLowerCase().trim() !== 'all cities' &&
      filters.city.toLowerCase().trim() !== 'pan-india'
    ) {
      const c = filters.city.toLowerCase().trim();
      list = list.filter(
        e =>
          (e.locationCity && e.locationCity.toLowerCase().includes(c)) ||
          c.includes((e.locationCity || '').toLowerCase()) ||
          (e.meetingPoint && e.meetingPoint.toLowerCase().includes(c))
      );
    }

    // 7. Text Search Filter (Title, Community, Meeting point, City, Activity, Description)
    if (filters?.search) {
      const q = filters.search.toLowerCase().trim();
      list = list.filter(
        e =>
          e.title.toLowerCase().includes(q) ||
          e.communityName.toLowerCase().includes(q) ||
          e.meetingPoint.toLowerCase().includes(q) ||
          e.locationCity.toLowerCase().includes(q) ||
          e.activity.toLowerCase().includes(q) ||
          (e.description && e.description.toLowerCase().includes(q))
      );
    }

    // 8. Enforce Closest-First Sort
    return list.sort((a, b) => a.distanceKm - b.distanceKm);
  }

  static async init(): Promise<void> {
    try {
      // Priority 1: Load from PostgreSQL (shared across all devices)
      if (DatabaseService.isConnected()) {
        const pgEvents = await DatabaseService.loadEventsFromPg();
        if (pgEvents.length > 0) {
          for (const e of pgEvents) {
            this.events.set(e.id, e);
          }
          console.log(`[EVENTS] Loaded ${this.events.size} event(s) from PostgreSQL.`);
        }
      }

      // Priority 2: Fallback to filesystem cache
      const persisted = await DatabaseService.getCollection<AltEventRecord>('events', []);
      for (const e of persisted) {
        this.events.set(e.id, e);
      }
      if (this.events.size > 0) {
        console.log(`[EVENTS] Loaded ${this.events.size} event(s) from filesystem cache.`);

        // Sync filesystem events to PostgreSQL if connected
        if (DatabaseService.isConnected()) {
          for (const e of persisted) {
            await DatabaseService.saveEventToPg(e);
          }
          console.log(`[EVENTS] Synced ${persisted.length} cached event(s) to PostgreSQL.`);
        }
      }
    } catch (err) {
      console.warn('[EVENTS] Failed to load persisted events:', err);
    }

    // Clean slate: Zero hardcoded seed events. Events are created dynamically by hosts.
  }

  /**
   * Retrieves full event details by ID.
   */
  static async getEventById(eventId: string): Promise<AltEventRecord> {
    let event = this.events.get(eventId);
    if (!event) {
      if (DatabaseService.isConnected()) {
        try {
          const pgEvents = await DatabaseService.loadEventsFromPg();
          const match = pgEvents.find((e) => e.id === eventId);
          if (match) {
            this.events.set(match.id, match);
            return match;
          }
        } catch {}
      }
      try {
        const fromDb = await DatabaseService.findById<AltEventRecord>('events', eventId);
        if (fromDb) {
          this.events.set(fromDb.id, fromDb);
          return fromDb;
        }
      } catch (error) {
        console.error(`[EVENTS] Failed to load event '${eventId}' from persistence:`, error);
      }
    }
    if (!event) {
      throw {
        statusCode: 404,
        code: 'EVENT_NOT_FOUND',
        message: `No event found with id '${eventId}'.`,
      };
    }
    return event;
  }

  /**
   * Creates an event (restricted to Organiser role).
   */
  static async createEvent(dto: CreateEventDto, hostUser: UserRecord): Promise<AltEventRecord> {
    const id = `evt_${Date.now()}`;
    const newEvent: AltEventRecord = {
      id,
      title: dto.title,
      communityId: dto.communityId || 'comm_stride',
      communityName: dto.communityName || 'Stride Collective',
      hostName: dto.hostName || hostUser.name || 'Host Captain',
      hostAvatar: hostUser.avatarUrl || '',
      coverImage: dto.coverImage || '',
      activity: dto.activity,
      date: dto.date || new Date().toISOString().split('T')[0],
      dateDisplay: dto.dateDisplay || dto.date || '',
      time: dto.time || '06:00 AM',
      duration: dto.duration || '2 HR',
      distanceKm: 0.8, // Immediate local area for creator
      meetingPoint: dto.meetingPoint,
      locationCity: dto.locationCity,
      coordinates: dto.coordinates,
      description: dto.description,
      ticketTypes: dto.ticketTypes || [
        { id: 'tt_free', name: 'Free Entry', price: 0, quantity: 50, availableQuantity: 50 },
      ],
      levels: dto.levels || [
        { id: 'lvl_all', name: 'All Paces Welcome', description: 'Social & inclusive group' },
      ],
      waiver: dto.waiver || {
        id: `wv_${id}`,
        title: `${dto.title} Safety Waiver`,
        content: 'By participating, I accept all physical activity safety guidelines and acknowledge risks.',
        version: '1.0',
        required: true,
      },
      capacity: dto.capacity || 50,
      attendeeCount: dto.attendeeCount || 0,
      refundPolicy: dto.refundPolicy || 'Full refund up to 24 hours before the event start.',
      isRecurring: Boolean(dto.isRecurring),
      recurrenceRule: dto.recurrenceRule || (dto.isRecurring ? 'weekly' : 'none'),
      status: 'upcoming',
      albumStatus: 'open',
      isAlbumPinned: false,
      clubId: dto.clubId,
      clubName: dto.clubName,
      isPaidEvent: dto.isPaidEvent !== undefined ? Boolean(dto.isPaidEvent) : (dto.eventPrice ? dto.eventPrice > 0 : false),
      eventPrice: typeof dto.eventPrice === 'number' ? dto.eventPrice : (parseFloat(dto.eventPrice as any) || 0),
      sectionToggles: dto.sectionToggles,
      sponsors: dto.sponsors,
      agenda: dto.agenda,
      logistics: dto.logistics,
    };

    this.events.set(id, newEvent);

    // Persist to PostgreSQL + filesystem (awaited, not fire-and-forget)
    try {
      await DatabaseService.upsert('events', newEvent);
      console.log(`[EVENTS] Event "${newEvent.title}" (${id}) created and persisted.`);
    } catch (e) {
      console.error('[EVENTS] Event persist error (event still in memory):', e);
    }

    return newEvent;
  }

  /**
   * Updates an existing event (restricted to event organizer or co-host).
   */
  static async updateEvent(
    eventId: string,
    updates: Partial<AltEventRecord>,
    user?: UserRecord
  ): Promise<AltEventRecord> {
    const existing = await this.getEventById(eventId);

    if (user && user.role !== 'organiser') {
      if (existing.hostName && user.name && existing.hostName.toLowerCase() !== user.name.toLowerCase()) {
        throw {
          statusCode: 403,
          code: 'FORBIDDEN',
          message: 'You are not authorized to modify this event.',
        };
      }
    }

    const updated: AltEventRecord = {
      ...existing,
      ...updates,
      id: existing.id,
      communityId: updates.communityId || existing.communityId,
      coordinates: updates.coordinates || existing.coordinates,
      ticketTypes: updates.ticketTypes || existing.ticketTypes,
      levels: updates.levels || existing.levels,
      waiver: updates.waiver || existing.waiver,
    };

    this.events.set(eventId, updated);

    try {
      await DatabaseService.upsert('events', updated);
      console.log(`[EVENTS] ✅ Event "${updated.title}" (${eventId}) updated and persisted in PostgreSQL.`);
    } catch (e) {
      console.error('[EVENTS] Event update persist error:', e);
    }

    return updated;
  }

  /**
   * Cancels an existing event.
   */
  static async cancelEvent(eventId: string, user?: UserRecord): Promise<AltEventRecord> {
    return await this.updateEvent(eventId, { status: 'cancelled' }, user);
  }

  /**
   * Permanently deletes an event and associated tickets from memory, PostgreSQL, and cache.
   */
  static async deleteEvent(eventId: string): Promise<void> {
    this.events.delete(eventId);
    this.chats.delete(eventId);

    if (DatabaseService.isConnected()) {
      try {
        await DatabaseService.query('DELETE FROM tickets WHERE event_id = $1;', [eventId]);
        await DatabaseService.query('DELETE FROM app_events WHERE id = $1;', [eventId]);
        console.log(`[EVENTS] Event ${eventId} permanently deleted from PostgreSQL.`);
      } catch (e) {
        console.warn(`[EVENTS] PG delete error for ${eventId}:`, e);
      }
    }

    try {
      const persisted = await DatabaseService.getCollection<AltEventRecord>('events', []);
      const filtered = persisted.filter(e => e.id !== eventId);
      await DatabaseService.saveCollection('events', filtered);
    } catch (e) {
      console.warn(`[EVENTS] File cache delete error:`, e);
    }
  }

  /**
   * Retrieves conversation chat messages for an event.
   */
  static async getEventChatMessages(eventId: string): Promise<EventChatMessageRecord[]> {
    await this.getEventById(eventId); // Validates event exists
    return this.chats.get(eventId) || [];
  }

  /**
   * Posts a verified chat message to the event's discussion board.
   */
  static async postChatMessage(
    eventId: string,
    dto: CreateChatMessageDto,
    user: UserRecord
  ): Promise<EventChatMessageRecord> {
    const event = await this.getEventById(eventId);

    if (event.status === 'cancelled') {
      throw {
        statusCode: 400,
        code: 'EVENT_CANCELLED',
        message: 'Cannot post messages to a cancelled event.',
      };
    }

    const currentMessages = this.chats.get(eventId) || [];
    const now = new Date();
    const timeDisplay = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const message: EventChatMessageRecord = {
      id: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      eventId,
      senderId: user.id,
      senderName: user.name,
      senderRole: user.role,
      text: dto.text,
      createdAt: now.toISOString(),
      timeDisplay,
    };

    currentMessages.push(message);
    this.chats.set(eventId, currentMessages);

    return message;
  }

  // --- Initial Seed Data ---

  private static seedDefaultEvents(): void {
    // Zero hardcoded seed events. Events are created dynamically by organizers.
  }
}
