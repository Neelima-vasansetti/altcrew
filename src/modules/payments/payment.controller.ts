import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { PaymentService } from './payment.service';
import { PaymentBookingService } from './payment-booking.service';
import { AuthenticatedRequest } from '../../middlewares/auth.middleware';
import { AuthService } from '../auth/auth.service';
import { UserRecord } from '../auth/auth.types';
import { TicketService } from '../tickets/ticket.service';
import { TicketRecord } from '../tickets/ticket.types';
import { DatabaseService } from '../../database/db.service';
import { ENV } from '../../config/env.config';

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] || character);

export class PaymentController {
  static async createOrder(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      let user: UserRecord;
      if (req.user) {
        user = await AuthService.getUserProfile(req.user.sub, req.user);
      } else if (req.body.userId) {
        const profile = await AuthService.getUserProfile(String(req.body.userId));
        user = {
          ...profile,
          name: req.body.userName || req.body.name || profile.name,
          phone: req.body.userPhone || req.body.phone || undefined,
          email: req.body.userEmail || req.body.email || profile.email,
        };
      } else {
        const name = req.body.userName || req.body.name;
        const phone = req.body.userPhone || req.body.phone;
        const email = req.body.userEmail || req.body.email;
        if (!name || (!phone && !email)) {
          res.status(400).json({
            success: false,
            error: {
              code: 'BUYER_DETAILS_REQUIRED',
              message: 'Provide a userId or a name and email or phone number.',
            },
          });
          return;
        }
        user = await AuthService.getOrCreateGuestUser(phone || email, name, email);
      }

      const order = await PaymentService.createOrder(req.body, user);
      res.status(200).json({ success: true, data: order });
    } catch (error) {
      next(error);
    }
  }

  static async verifyPayment(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const ticket = await PaymentService.verifyPayment({
        orderId: req.body.razorpay_order_id || req.body.orderId,
        paymentId: req.body.razorpay_payment_id || req.body.paymentId,
        signature: req.body.razorpay_signature || req.body.signature,
      });
      res.status(200).json({ success: true, data: { ticket } });
    } catch (error) {
      next(error);
    }
  }

  static async webhook(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({ success: false, error: { code: 'INVALID_WEBHOOK_BODY' } });
        return;
      }

      const signature = req.header('x-razorpay-signature') || '';
      if (!PaymentService.verifyWebhookSignature(req.body, signature)) {
        res.status(400).json({ success: false, error: { code: 'INVALID_WEBHOOK_SIGNATURE' } });
        return;
      }

      const event = JSON.parse(req.body.toString('utf8'));
      if (event.event !== 'payment.captured') {
        res.status(200).json({ success: true, ignored: true });
        return;
      }
      const ticket = await PaymentService.handleCapturedWebhook(event.payload?.payment?.entity);
      res.status(200).json({ success: true, ticketId: ticket.id });
    } catch (error) {
      next(error);
    }
  }

  static async getConfig(_req: Request, res: Response): Promise<void> {
    res.status(200).json({
      success: true,
      data: { keyId: ENV.RAZORPAY.KEY_ID, currency: 'INR' },
    });
  }

  static async checkOrderStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { orderId } = req.params;
      let ticket = TicketService.getTicketByOrderId(orderId);
      if (!ticket && DatabaseService.isConnected()) {
        try {
          const pgResult = await DatabaseService.query('SELECT * FROM public.tickets WHERE order_id = $1 LIMIT 1', [orderId]);
          if (pgResult.rows[0]) {
            const r = pgResult.rows[0];
            const fromDb: TicketRecord = {
              id: r.id,
              eventId: r.event_id,
              eventTitle: r.event_title || 'Alt Crew Athletics Event',
              userId: r.user_id,
              userName: r.user_name,
              userPhone: r.user_phone,
              status: r.status,
              ticketTypeId: r.ticket_type_id,
              ticketTypeName: r.ticket_type_name,
              price: Number(r.price),
              seats: Number(r.seats) || 1,
              selectedLevel: r.selected_level,
              nameVisibility: r.name_visibility,
              waiverSigned: true,
              orderId: r.order_id,
              qrCode: r.qr_code,
              eventDate: r.event_date,
              eventDateDisplay: r.event_date_display,
              eventTime: r.event_time,
              eventLocation: r.event_location,
              eventCoverImage: r.event_cover_image,
              qrSignature: r.qr_signature,
              purchaseDate: r.purchase_date,
            };
            ticket = fromDb;
            TicketService.cacheTicket(fromDb);
          }
        } catch {}
      }
      if (!ticket) {
        const allTickets = await DatabaseService.getCollection<any>('tickets', []);
        ticket = allTickets.find((record: any) => record.orderId === orderId);
        if (ticket) TicketService.cacheTicket(ticket);
      }

      res.status(200).json(ticket
        ? { success: true, status: 'paid', ticket }
        : { success: true, status: 'pending' });
    } catch (error) {
      next(error);
    }
  }

  static async renderCheckoutPage(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const orderId = String(req.query.orderId || '');
      const booking = orderId ? await PaymentBookingService.getByOrderId(orderId) : undefined;
      if (!booking || booking.status !== 'PENDING') {
        res.status(404).send('This payment checkout could not be found or is no longer active.');
        return;
      }

      const nonce = crypto.randomBytes(18).toString('base64');
      const checkoutData = JSON.stringify({
        key: ENV.RAZORPAY.KEY_ID,
        amount: booking.amountPaise,
        currency: booking.currency,
        orderId: booking.razorpayOrderId,
        eventTitle: booking.eventTitle,
        userName: booking.userName,
        userPhone: booking.userPhone,
        userEmail: booking.userEmail,
      }).replace(/</g, '\\u003c');

      res.setHeader(
        'Content-Security-Policy',
        `default-src 'self'; script-src 'self' 'nonce-${nonce}' https://checkout.razorpay.com https://*.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://*.razorpay.com; frame-src https://*.razorpay.com; form-action 'self' https://*.razorpay.com; object-src 'none'; base-uri 'self'`
      );

      const title = escapeHtml(booking.eventTitle);
      const amount = booking.amount.toLocaleString('en-IN');
      res.type('html').send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Alt Crew · Secure Checkout</title>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #08090c; color: #fff2dc; font-family: system-ui, sans-serif; text-align: center; }
    main { width: 100%; max-width: 440px; padding: 36px 28px; border: 1px solid #262936; border-radius: 24px; background: #12141a; }
    .badge { color: #ff5500; font-weight: 800; font-size: 12px; }
    h1 { margin: 18px 0 8px; font-size: 25px; }
    p { color: #9ca3af; line-height: 1.5; }
    .amount { margin: 28px 0; color: #ff5500; font-size: 42px; font-weight: 900; }
    button { width: 100%; min-height: 56px; border: 0; border-radius: 14px; background: #ff5500; color: #08090c; font-weight: 900; font-size: 15px; cursor: pointer; }
    button:disabled { opacity: .6; cursor: wait; }
    #status { min-height: 24px; margin-top: 18px; }
    #status.error { color: #ff7777; }
  </style>
</head>
<body>
  <main>
    <div class="badge">SECURE RAZORPAY CHECKOUT</div>
    <h1>ALT CREW ATHLETICS</h1>
    <p>${title}</p>
    <div class="amount">₹${amount}</div>
    <button id="payBtn" type="button">PAY ₹${amount} VIA RAZORPAY</button>
    <p id="status" role="status" aria-live="polite"></p>
  </main>
  <script nonce="${nonce}">
    const CFG = ${checkoutData};
    const button = document.getElementById('payBtn');
    const status = document.getElementById('status');
    const showError = (message) => {
      console.error('[RAZORPAY]', message);
      status.className = 'error';
      status.textContent = message;
      button.disabled = false;
      button.textContent = 'RETRY PAYMENT';
    };

    button.addEventListener('click', () => {
      if (typeof window.Razorpay !== 'function') {
        showError('Razorpay checkout did not load. Check your internet connection and retry.');
        return;
      }
      button.disabled = true;
      button.textContent = 'OPENING SECURE CHECKOUT…';
      status.className = '';
      status.textContent = '';
      try {
        const checkout = new window.Razorpay({
          key: CFG.key,
          amount: CFG.amount,
          currency: CFG.currency,
          order_id: CFG.orderId,
          name: 'Alt Crew Athletics',
          description: CFG.eventTitle,
          prefill: { name: CFG.userName, email: CFG.userEmail, contact: CFG.userPhone },
          theme: { color: '#FF5500' },
          handler: async (payment) => {
            button.textContent = 'VERIFYING PAYMENT…';
            status.textContent = 'Verifying payment and preparing your ticket…';
            try {
              const response = await fetch('/api/v1/payments/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payment)
              });
              const result = await response.json();
              if (!response.ok || !result.success || !result.data?.ticket?.id) {
                throw new Error(result.error?.message || 'Payment verification failed.');
              }
              window.location.assign('/api/v1/tickets/' + encodeURIComponent(result.data.ticket.id) + '/page');
            } catch (error) {
              console.error('[RAZORPAY] Payment verification request failed:', error);
              showError(error.message || 'Could not verify payment. Please contact support.');
            }
          },
          modal: {
            ondismiss: () => {
              status.textContent = 'Checkout was closed. You can retry when ready.';
              button.disabled = false;
              button.textContent = 'RETRY PAYMENT';
            }
          }
        });
        checkout.on('payment.failed', (event) => {
          showError(event.error?.description || 'Payment failed. Please try another payment method.');
        });
        checkout.open();
      } catch (error) {
        console.error('[RAZORPAY] Failed to open checkout:', error);
        showError(error.message || 'Could not open Razorpay checkout.');
      }
    });

    window.addEventListener('DOMContentLoaded', () => {
      setTimeout(() => {
        if (button && !button.disabled) {
          button.click();
        }
      }, 400);
    });

    const checkoutScript = document.querySelector('script[src*="checkout.js"]');
    checkoutScript.addEventListener('error', () => showError('Razorpay checkout could not load.'));
  </script>
</body>
</html>`);
    } catch (error) {
      next(error);
    }
  }

  private static hostBankCache = new Map<string, any>();

  static async hostOnboarding(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { hostPhone, pan, accountNumber, ifsc, accountHolderName, bankName, simulateMismatch } = req.body;
      const cleanPhone = (hostPhone || '9515233587').replace(/\D/g, '').slice(-10);
      const data = {
        hostPhone: cleanPhone,
        pan: pan || 'ABCDE1234F',
        accountNumber: accountNumber || '987654321098',
        ifsc: ifsc || 'HDFC0001234',
        accountHolderName: accountHolderName || 'Host Captain',
        bankName: bankName || 'HDFC Bank',
        status: simulateMismatch === true ? 'mismatch' : 'verified',
        verifiedAt: new Date().toISOString(),
        razorpayAccountId: `acc_rzp_${cleanPhone}`,
      };
      PaymentController.hostBankCache.set(cleanPhone, data);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }

  static async getHostPaymentStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const cleanPhone = (req.params.hostPhone || '9515233587').replace(/\D/g, '').slice(-10);
      const data = PaymentController.hostBankCache.get(cleanPhone) || {
        hostPhone: cleanPhone,
        status: cleanPhone === '9515233587' ? 'verified' : 'not_setup',
        pan: 'ABCDE1234F',
        accountNumber: '••••••••1098',
        ifsc: 'HDFC0001234',
        accountHolderName: 'Host Captain',
        bankName: 'HDFC Bank',
        razorpayAccountId: `acc_rzp_${cleanPhone}`,
        verifiedAt: new Date().toISOString(),
      };
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }

  static async updateHostPaymentStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { hostPhone, status } = req.body;
      const cleanPhone = (hostPhone || '9515233587').replace(/\D/g, '').slice(-10);
      const data = PaymentController.hostBankCache.get(cleanPhone) || {
        hostPhone: cleanPhone,
        pan: 'ABCDE1234F',
        accountNumber: '••••••••1098',
        ifsc: 'HDFC0001234',
        accountHolderName: 'Host Captain',
        bankName: 'HDFC Bank',
      };
      data.status = status || 'verified';
      data.updatedAt = new Date().toISOString();
      PaymentController.hostBankCache.set(cleanPhone, data);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
}
