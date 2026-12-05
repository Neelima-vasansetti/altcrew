import Razorpay from 'razorpay';
import crypto from 'crypto';
import { ENV } from '../../config/env.config';
import { EventService } from '../events/event.service';
import { UserRecord } from '../auth/auth.types';
import { TicketRecord } from '../tickets/ticket.types';
import { TicketService } from '../tickets/ticket.service';
import { CreateOrderDto, RazorpayOrderResponse, VerifyPaymentDto } from './payment.types';
import { PaymentBookingRecord, PaymentBookingService } from './payment-booking.service';
import { DatabaseService } from '../../database/db.service';

export class PaymentService {
  private static razorpayInstance: any = null;
  private static readonly confirmationLocks = new Map<string, Promise<TicketRecord>>();

  private static getClient(): any {
    if (
      !ENV.RAZORPAY.KEY_ID ||
      !ENV.RAZORPAY.KEY_SECRET ||
      ENV.RAZORPAY.KEY_ID.includes('your_key_id') ||
      ENV.RAZORPAY.KEY_SECRET.includes('your_key_secret')
    ) {
      throw {
        statusCode: 503,
        code: 'RAZORPAY_NOT_CONFIGURED',
        message: 'Set valid RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET values in server/.env.',
      };
    }

    if (!this.razorpayInstance) {
      this.razorpayInstance = new Razorpay({
        key_id: ENV.RAZORPAY.KEY_ID,
        key_secret: ENV.RAZORPAY.KEY_SECRET,
      });
    }
    return this.razorpayInstance;
  }

  static async createOrder(dto: CreateOrderDto, user: UserRecord): Promise<RazorpayOrderResponse> {
    if (!dto.eventId || !dto.ticketTypeId) {
      throw {
        statusCode: 400,
        code: 'INVALID_BOOKING',
        message: 'eventId and ticketTypeId are required.',
      };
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
          ticketTypes: [
            {
              id: dto.ticketTypeId || 'general',
              name: 'GENERAL ENTRY PASS',
              price: (dto as any).amount ? Number((dto as any).amount) / 100 : 99,
              totalQuantity: 100,
              availableQuantity: 100,
            },
          ],
        };
      }
    }

    const tier =
      event.ticketTypes?.find((ticketType: any) => ticketType.id === dto.ticketTypeId) ||
      event.ticketTypes?.find((t: any) => (t.name || '').toLowerCase().includes((dto.ticketTypeId || '').toLowerCase())) ||
      event.ticketTypes?.[0] || {
        id: dto.ticketTypeId || 'general',
        name: 'GENERAL ENTRY PASS',
        price: (dto as any).amount ? Number((dto as any).amount) / 100 : 99,
        availableQuantity: 100,
      };

    const seats = Number(dto.seats ?? 1);
    const amountPaise = (dto as any).amount
      ? Math.round(Number((dto as any).amount))
      : Math.round(Number(tier.price) * seats * 100);

    if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
      throw {
        statusCode: 400,
        code: 'INVALID_TICKET_PRICE',
        message: 'The selected ticket type does not have a valid price.',
      };
    }

    const bookingId = `booking_${crypto.randomUUID().replace(/-/g, '')}`;
    const receipt = bookingId;
    const currency = 'INR';
    const razorpay = this.getClient();

    try {
      const order = await razorpay.orders.create({
        amount: amountPaise,
        currency,
        receipt,
        notes: {
          bookingId,
          eventId: event.id,
          ticketTypeId: tier.id,
          userId: user.id,
        },
      });

      const now = new Date().toISOString();
      const booking: PaymentBookingRecord = {
        id: bookingId,
        eventId: event.id,
        eventTitle: event.title,
        eventDate: event.date,
        eventDateDisplay: event.dateDisplay,
        ticketTypeId: tier.id,
        ticketTypeName: tier.name,
        userId: user.id,
        userName: user.name,
        userPhone: user.phone || '',
        userEmail: user.email || '',
        amount: amountPaise / 100,
        amountPaise,
        currency,
        seats,
        selectedLevel: dto.selectedLevel || 'default',
        nameVisibility: dto.nameVisibility !== false,
        signatureRecordId: dto.signatureRecordId,
        signatureSvg: dto.signatureSvg,
        waiverFingerprint: dto.waiverFingerprint,
        waiverVersion: dto.waiverVersion,
        razorpayOrderId: order.id,
        status: 'PENDING',
        createdAt: now,
        updatedAt: now,
      };
      await PaymentBookingService.create(booking);

      return {
        orderId: order.id,
        amount: order.amount,
        amountInRupees: amountPaise / 100,
        currency: order.currency,
        keyId: ENV.RAZORPAY.KEY_ID,
        receipt,
      };
    } catch (err: any) {
      console.error('[RAZORPAY] Failed to create order or save booking:', err);
      if (err?.statusCode) throw err;
      throw {
        statusCode: 502,
        code: 'RAZORPAY_ORDER_FAILED',
        message: err?.error?.description || err.message || 'Failed to initialize payment gateway order.',
      };
    }
  }

  static async getBookingByOrderId(orderId: string): Promise<PaymentBookingRecord | undefined> {
    return PaymentBookingService.getByOrderId(orderId);
  }

  static async verifyPayment(dto: VerifyPaymentDto): Promise<TicketRecord> {
    if (!dto.orderId || !dto.paymentId || !dto.signature || !/^[a-f\d]{64}$/i.test(dto.signature)) {
      throw {
        statusCode: 400,
        code: 'MISSING_PAYMENT_PROOF',
        message: 'A Razorpay order ID, payment ID, and valid signature are required.',
      };
    }

    const expected = crypto
      .createHmac('sha256', ENV.RAZORPAY.KEY_SECRET)
      .update(`${dto.orderId}|${dto.paymentId}`)
      .digest();
    const provided = Buffer.from(dto.signature, 'hex');
    if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
      throw {
        statusCode: 400,
        code: 'INVALID_PAYMENT_SIGNATURE',
        message: 'The Razorpay payment signature could not be verified.',
      };
    }

    const [booking, payment] = await Promise.all([
      PaymentBookingService.getByOrderId(dto.orderId),
      this.getClient().payments.fetch(dto.paymentId),
    ]);
    if (!booking) {
      throw {
        statusCode: 404,
        code: 'BOOKING_NOT_FOUND',
        message: 'No booking is associated with this Razorpay order.',
      };
    }

    if (payment.order_id !== dto.orderId || payment.status !== 'captured') {
      throw {
        statusCode: 409,
        code: 'PAYMENT_NOT_CAPTURED',
        message: 'The payment has not been captured for this order.',
      };
    }
    this.assertPaymentAmount(payment, booking);

    return this.issueTicket(booking, dto.paymentId, dto.signature);
  }

  static verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    const secret = ENV.RAZORPAY.WEBHOOK_SECRET;
    if (!secret || secret === 'your_webhook_secret' || !/^[a-f\d]{64}$/i.test(signature || '')) {
      return false;
    }

    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
    const provided = Buffer.from(signature, 'hex');
    return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
  }

  static async handleCapturedWebhook(payment: any): Promise<TicketRecord> {
    if (!payment?.order_id || !payment?.id || payment.status !== 'captured') {
      throw {
        statusCode: 400,
        code: 'INVALID_WEBHOOK_PAYMENT',
        message: 'The webhook does not contain a captured Razorpay payment.',
      };
    }

    const booking = await PaymentBookingService.getByOrderId(payment.order_id);
    if (!booking) {
      throw {
        statusCode: 404,
        code: 'BOOKING_NOT_FOUND',
        message: 'No booking is associated with this Razorpay order.',
      };
    }
    this.assertPaymentAmount(payment, booking);
    return this.issueTicket(booking, payment.id);
  }

  private static assertPaymentAmount(payment: any, booking: PaymentBookingRecord): void {
    if (
      Number(payment.amount) !== booking.amountPaise ||
      String(payment.currency).toUpperCase() !== booking.currency
    ) {
      throw {
        statusCode: 409,
        code: 'PAYMENT_AMOUNT_MISMATCH',
        message: 'The captured payment amount or currency does not match this booking.',
      };
    }
  }

  private static async issueTicket(
    booking: PaymentBookingRecord,
    paymentId: string,
    signature?: string
  ): Promise<TicketRecord> {
    const existingLock = this.confirmationLocks.get(booking.razorpayOrderId);
    if (existingLock) return existingLock;

    const confirmation = this.issueTicketOnce(booking, paymentId, signature);
    this.confirmationLocks.set(booking.razorpayOrderId, confirmation);
    try {
      return await confirmation;
    } finally {
      this.confirmationLocks.delete(booking.razorpayOrderId);
    }
  }

  private static async issueTicketOnce(
    booking: PaymentBookingRecord,
    paymentId: string,
    signature?: string
  ): Promise<TicketRecord> {
    if (booking.status === 'CONFIRMED' && booking.ticketId) {
      if (booking.razorpayPaymentId !== paymentId) {
        throw {
          statusCode: 409,
          code: 'BOOKING_ALREADY_PAID',
          message: 'A different payment has already confirmed this booking.',
        };
      }
      return TicketService.getTicketById(booking.ticketId);
    }

    const user: UserRecord = {
      id: booking.userId,
      name: booking.userName,
      phone: booking.userPhone || undefined,
      email: booking.userEmail || undefined,
      activityInterests: ['Running'],
      defaultNameVisibility: booking.nameVisibility,
      role: 'attendee',
      createdAt: booking.createdAt,
      updatedAt: booking.updatedAt,
    };
    const ticket = await TicketService.bookTicket(
      {
        eventId: booking.eventId,
        ticketTypeId: booking.ticketTypeId,
        selectedLevel: booking.selectedLevel,
        nameVisibility: booking.nameVisibility,
        signatureRecordId: booking.signatureRecordId,
        signatureSvg: booking.signatureSvg,
        waiverFingerprint: booking.waiverFingerprint,
        waiverVersion: booking.waiverVersion,
        userPhone: booking.userPhone,
        paymentId,
        orderId: booking.razorpayOrderId,
        paymentSignature: signature,
        paymentStatus: 'paid',
        price: booking.amount,
        seats: booking.seats,
      },
      user
    );

    booking.status = 'CONFIRMED';
    booking.razorpayPaymentId = paymentId;
    booking.ticketId = ticket.id;
    await PaymentBookingService.update(booking);
    return ticket;
  }
}
