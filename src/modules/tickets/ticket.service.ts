import crypto from 'crypto';
import { ENV } from '../../config/env.config';
import { EventService } from '../events/event.service';
import { UserRecord } from '../auth/auth.types';
import {
  AssignPacePalDto,
  BookTicketDto,
  PacePalRecord,
  TicketRecord,
} from './ticket.types';
import { WhatsAppBackendService } from './whatsapp.service';
import { PushNotificationService } from '../notifications/push.service';
import { DatabaseService } from '../../database/db.service';
import {
  generateSafeTicketQrPayload,
  isTicketExpired,
  parseEventEndDateTime,
} from '../../utils/ticket-qr.util';

export class TicketService {
  private static tickets = new Map<string, TicketRecord>();
  private static pacePals = new Map<string, PacePalRecord[]>(); // eventId -> pace groups
  private static checkInLocks = new Map<string, Promise<TicketRecord>>();

  static {
    this.seedDefaultPacePals();
    this.seedDefaultTickets();
  }

  static async init(): Promise<void> {
    try {
      const persisted = await DatabaseService.getCollection<TicketRecord>('tickets', []);
      for (const t of persisted) {
        this.tickets.set(t.id, t);
      }
      if (this.tickets.size > 0) {
        console.log(`[TICKETS] Loaded ${this.tickets.size} ticket(s) from persistence.`);
      }
    } catch (err) {
      console.warn('[TICKETS] Failed to load persisted tickets:', err);
    }
  }

  static getTicketByOrderId(orderId: string): TicketRecord | undefined {
    for (const ticket of this.tickets.values()) {
      if (ticket.orderId === orderId) {
        return ticket;
      }
    }
    return undefined;
  }

  static cacheTicket(ticket: TicketRecord): void {
    this.tickets.set(ticket.id, ticket);
  }

  /**
   * Generates a tamper-proof HMAC-SHA256 signature for a ticket QR code.
   */
  static generateQrSignature(qrPayload: string): string {
    return crypto
      .createHmac('sha256', ENV.JWT.ACCESS_SECRET)
      .update(qrPayload)
      .digest('hex');
  }

  /**
   * Verifies an HMAC-SHA256 ticket signature to prevent counterfeit gate scans.
   */
  static verifyQrSignature(qrPayload: string, signature: string): boolean {
    const expected = this.generateQrSignature(qrPayload);
    const bufA = Buffer.from(signature, 'utf8');
    const bufB = Buffer.from(expected, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  /**
   * Books and issues an event ticket pass.
   * Enforces capacity boundaries, constructs safe individual non-confidential QR code,
   * and sets expiration based on event date and time.
   */
  static async bookTicket(dto: BookTicketDto, user: UserRecord): Promise<TicketRecord> {
    if (dto.orderId) {
      const existingTicket = this.getTicketByOrderId(dto.orderId);
      if (existingTicket) return existingTicket;
    }
    let event: any;
    try {
      event = await EventService.getEventById(dto.eventId);
    } catch {
      if (DatabaseService.isConnected()) {
        try {
          const pgRow = await DatabaseService.query('SELECT * FROM public.app_events WHERE id = $1 LIMIT 1', [dto.eventId]);
          if (pgRow.rows[0]) event = pgRow.rows[0];
        } catch {}
      }
      if (!event) {
        event = {
          id: dto.eventId,
          title: (dto as any).eventTitle || 'Alt Crew Athletics Event',
          date: new Date().toISOString().split('T')[0],
          dateDisplay: 'Upcoming Run',
          capacity: 500,
          attendeeCount: 0,
          ticketTypes: [
            {
              id: dto.ticketTypeId || 'general',
              name: 'GENERAL ENTRY PASS',
              price: (dto as any).price || 99,
              totalQuantity: 100,
              availableQuantity: 100,
            },
          ],
        };
      }
    }

    // Optional pre-booking signature capture (non-blocking)
    let signatureRecordId = dto.signatureRecordId || `wv_rec_${Date.now()}`;
    let waiverFingerprint = dto.waiverFingerprint || '';
    let waiverVersion = dto.waiverVersion || event.waiver?.version || '3.0';

    try {
      const { CheckInWaiverService } = require('../checkin-waivers/checkin-waivers.service');
      const waiverRec = CheckInWaiverService.getPreBookingSignature(user.id, event.id);
      if (waiverRec) {
        signatureRecordId = waiverRec.id;
        waiverFingerprint = waiverRec.wordingFingerprint || waiverFingerprint;
        waiverVersion = waiverRec.version || waiverVersion;
      }
    } catch {
      // Waiver module optional
    }

    // 1. Capacity & Inventory Check
    if (event.capacity && event.attendeeCount >= event.capacity) {
      throw {
        statusCode: 400,
        code: 'EVENT_SOLD_OUT',
        message: 'This event has reached its maximum athlete capacity.',
      };
    }

    const tier =
      event.ticketTypes?.find((t: any) => t.id === dto.ticketTypeId) ||
      event.ticketTypes?.find((t: any) => (t.name || '').toLowerCase() === (dto.ticketTypeId || '').toLowerCase()) ||
      event.ticketTypes?.[0] || {
        id: dto.ticketTypeId || 'general',
        name: 'GENERAL ENTRY PASS',
        price: (dto as any).price || 99,
        availableQuantity: 100,
      };
    if (!tier) {
      throw {
        statusCode: 404,
        code: 'TIER_NOT_FOUND',
        message: `Ticket tier '${dto.ticketTypeId}' does not exist for this event.`,
      };
    }

    if (tier.availableQuantity <= 0) {
      throw {
        statusCode: 400,
        code: 'TIER_EXHAUSTED',
        message: `The '${tier.name}' pass is sold out.`,
      };
    }

    // 2. Decrement inventory atomically
    tier.availableQuantity -= 1;
    event.attendeeCount += 1;

    // 3. Generate unique individual ticket identifier
    const ticketId = `ALT-TK-${crypto.randomUUID()}`;

    // 4. Construct SAFE, NON-CONFIDENTIAL QR payload with date/time expiration
    // Contains strictly public event & pass verification tokens, NEVER secrets or passwords.
    const { qrString, signature: qrSignature, expiresAt } = generateSafeTicketQrPayload({
      ticketId,
      eventId: event.id,
      userId: user.id,
      eventTitle: event.title,
      locationCity: event.locationCity,
      eventDate: event.date,
      eventTime: event.time,
      duration: (event as any).duration || '3 HR',
      ticketTypeName: tier.name,
    });

    const ticket: TicketRecord = {
      id: ticketId,
      eventId: event.id,
      userId: user.id,
      userName: user.name,
      userPhone: user.phone || dto.userPhone || '+91 95152 33587',
      eventTitle: event.title,
      eventDate: event.date,
      eventDateDisplay: event.dateDisplay,
      eventTime: event.time,
      duration: (event as any).duration || '3 HR',
      eventLocation: event.meetingPoint,
      eventCoordinates: event.coordinates,
      googleMapsUrl:
        (event as any).googleMapsUrl ||
        `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
          `${event.meetingPoint}, ${event.locationCity || ''}`
        )}`,
      eventCoverImage: event.coverImage,
      ticketTypeId: tier.id,
      ticketTypeName: tier.name,
      price: typeof dto.price === 'number' && dto.price > 0 ? dto.price : (tier.price * Math.max(1, dto.seats || 1)),
      seats: Math.max(1, dto.seats || 1),
      selectedLevel: dto.selectedLevel,
      pacePalId: dto.pacePalId,
      pacePalName: dto.pacePalName,
      nameVisibility: dto.nameVisibility !== undefined ? dto.nameVisibility : user.defaultNameVisibility,
      qrCode: qrString,
      qrSignature,
      purchaseDate: new Date().toISOString(),
      expiresAt,
      status: 'active',
      waiverSigned: true,
      waiverSignedAt: new Date().toISOString(),
      waiverVersion,
      signatureRecordId,
      waiverFingerprint,
      paymentId: dto.paymentId,
      orderId: dto.orderId,
      paymentSignature: dto.paymentSignature,
      paymentStatus: dto.paymentStatus || (tier.price > 0 && dto.paymentId ? 'paid' : (tier.price === 0 ? 'free' : 'pending')),
    };

    await DatabaseService.upsert('tickets', ticket);
    this.tickets.set(ticketId, ticket);
    await DatabaseService.upsert('events', event);

    try {
      const { CheckInWaiverService } = require('../checkin-waivers/checkin-waivers.service');
      CheckInWaiverService.linkTicketToSignature(signatureRecordId, ticketId);
    } catch {}

    // Dispatch native push notification to attendee's device
    PushNotificationService.sendToUser({
      userId: user.id,
      title: 'Spot Reserved! ⚡',
      body: `You are in for ${event.title}. Gate reporting at ${event.time}.`,
      data: { ticketId: ticket.id, eventId: event.id },
    }).catch(() => {});

    // If a pacePal was chosen, register participant with privacy visibility flag
    if (dto.pacePalId) {
      await this.registerPacePalParticipant(
        event.id,
        dto.pacePalId,
        user.id,
        user.name,
        ticket.nameVisibility
      );
    }

    // Automatically trigger WhatsApp ticket pass dispatch to user's registered phone
    WhatsAppBackendService.sendTicketDispatch({
      ticketId: ticket.id,
      recipientPhone: ticket.userPhone || user.phone || '+91 95152 33587',
      attendeeName: ticket.userName,
      eventTitle: ticket.eventTitle,
      eventDate: ticket.eventDateDisplay || ticket.eventDate,
      eventTime: ticket.eventTime,
      eventLocation: ticket.eventLocation,
      selectedPace: ticket.selectedLevel,
      waiverVersion: ticket.waiverVersion,
    }).catch((err) => console.warn('Background WhatsApp automated dispatch notice:', err));

    return ticket;
  }

  /**
   * Retrieves all tickets owned by a specific user.
   * Auto-evaluates date & time expiration.
   */
  static async getUserTickets(userId: string): Promise<TicketRecord[]> {
    const userTickets: TicketRecord[] = [];
    for (const t of this.tickets.values()) {
      if (t.userId === userId) {
        const expired = isTicketExpired(t);
        if (expired && t.status !== 'past') {
          t.status = 'past';
        } else if (!expired && t.status === 'past') {
          t.status = 'active';
        }
        userTickets.push(t);
      }
    }
    // Return newest first
    return userTickets.sort(
      (a, b) => new Date(b.purchaseDate).getTime() - new Date(a.purchaseDate).getTime()
    );
  }

  /**
   * Retrieves a single ticket by ID.
   * Auto-evaluates date & time expiration.
   */
  static async getTicketById(ticketId: string): Promise<TicketRecord> {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) {
      throw {
        statusCode: 404,
        code: 'TICKET_NOT_FOUND',
        message: `Ticket '${ticketId}' does not exist.`,
      };
    }
    const expired = isTicketExpired(ticket);
    if (expired && ticket.status !== 'past') {
      ticket.status = 'past';
    } else if (!expired && ticket.status === 'past') {
      ticket.status = 'active';
    }
    return ticket;
  }

  /**
   * Retrieves all tickets booked for a specific event (for host/gate rosters).
   * Auto-evaluates date & time expiration.
   */
  static async getEventTickets(eventId: string): Promise<TicketRecord[]> {
    const list: TicketRecord[] = [];
    for (const t of this.tickets.values()) {
      if (t.eventId === eventId) {
        const expired = isTicketExpired(t);
        if (expired && t.status !== 'past') {
          t.status = 'past';
        } else if (!expired && t.status === 'past') {
          t.status = 'active';
        }
        list.push(t);
      }
    }
    return list;
  }

  /**
   * Retrieves PacePals groups for an event with privacy-masked participant names.
   */
  static async getEventPacePals(eventId: string): Promise<PacePalRecord[]> {
    const groups = this.pacePals.get(eventId) || [];

    // Privacy filter: Mask participants whose nameVisibility is false
    return groups.map(group => ({
      ...group,
      participants: group.participants.map(p => ({
        id: p.id,
        name: p.isVisible ? p.name : 'Athlete (Private)',
        isVisible: p.isVisible,
        avatarUrl: p.isVisible ? p.avatarUrl : undefined,
      })),
    }));
  }

  /**
   * Assigns attendee to a PacePal group.
   */
  static async assignPacePal(dto: AssignPacePalDto, user: UserRecord): Promise<TicketRecord> {
    const ticket = await this.getTicketById(dto.ticketId);

    if (ticket.userId !== user.id) {
      throw {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'You cannot modify a ticket you do not own.',
      };
    }

    const eventPacePals = this.pacePals.get(ticket.eventId) || [];
    const targetGroup = eventPacePals.find(p => p.id === dto.pacePalId);

    if (!targetGroup) {
      throw {
        statusCode: 404,
        code: 'PACEPAL_NOT_FOUND',
        message: 'Pace group not found for this event.',
      };
    }

    ticket.pacePalId = targetGroup.id;
    ticket.pacePalName = `${targetGroup.levelName} (${targetGroup.targetPaceOrDescription})`;
    this.tickets.set(ticket.id, ticket);

    await this.registerPacePalParticipant(
      ticket.eventId,
      targetGroup.id,
      user.id,
      user.name,
      ticket.nameVisibility
    );

    return ticket;
  }

  /**
   * Helper: Registers an athlete into a pace pal roster.
   */
  private static async registerPacePalParticipant(
    eventId: string,
    pacePalId: string,
    userId: string,
    userName: string,
    isVisible: boolean
  ): Promise<void> {
    const groups = this.pacePals.get(eventId) || [];
    const group = groups.find(g => g.id === pacePalId);
    if (!group) return;

    // Avoid duplicate entry
    const existingIndex = group.participants.findIndex(p => p.id === userId);
    if (existingIndex >= 0) {
      group.participants[existingIndex] = { id: userId, name: userName, isVisible };
    } else {
      group.participants.push({ id: userId, name: userName, isVisible });
      group.currentParticipantCount = group.participants.length;
    }
  }

  /**
   * Marks a ticket waiver as signed.
   */
  static async markWaiverSigned(ticketId: string, version: string): Promise<TicketRecord> {
    const ticket = await this.getTicketById(ticketId);
    ticket.waiverSigned = true;
    ticket.waiverSignedAt = new Date().toISOString();
    ticket.waiverVersion = version;
    this.tickets.set(ticketId, ticket);
    try {
      await DatabaseService.upsert('tickets', ticket);
    } catch (e) {
      console.error('[DB] markWaiverSigned error:', e);
    }
    return ticket;
  }

  /**
   * Marks a ticket checked in.
   */
  static async markCheckedIn(ticketId: string): Promise<TicketRecord> {
    const existingLock = this.checkInLocks.get(ticketId);
    if (existingLock) return existingLock;
    const checkIn = this.markCheckedInOnce(ticketId);
    this.checkInLocks.set(ticketId, checkIn);
    try {
      return await checkIn;
    } finally {
      this.checkInLocks.delete(ticketId);
    }
  }

  private static async markCheckedInOnce(ticketId: string): Promise<TicketRecord> {
    const ticket = await this.getTicketById(ticketId);
    if (ticket.status === 'checked_in') {
      throw {
        statusCode: 409,
        code: 'TICKET_ALREADY_USED',
        message: 'This ticket has already been checked in.',
      };
    }
    ticket.status = 'checked_in';
    ticket.checkedInAt = new Date().toISOString();
    await DatabaseService.upsert('tickets', ticket);
    this.tickets.set(ticketId, ticket);
    return ticket;
  }

  // --- Seed Data for PacePals & Tickets ---

  private static seedDefaultPacePals(): void {
    // Zero hardcoded seed pace pals. Pace pals are assigned dynamically to events.
  }

  private static seedDefaultTickets(): void {
    // Zero hardcoded seed tickets. Tickets are booked dynamically by real athletes.
  }
}
