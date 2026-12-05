import { Router } from 'express';
import { TicketController } from './ticket.controller';
import { TicketValidator } from './ticket.validator';
import { requireAuth, optionalAuth } from '../../middlewares/auth.middleware';

const router = Router();

// Retrieve PacePals for an event (Page 09)
router.get(
  '/pacepals/:eventId',
  TicketController.getPacePals
);

// Book ticket pass with cryptographic QR code (Supports authenticated and guest athletes)
router.post(
  '/book',
  optionalAuth,
  TicketValidator.validateBookTicket,
  TicketController.bookTicket
);

// Retrieve current user's tickets (Supports authenticated and guest fallback) (Page 11)
router.get(
  '/my-tickets',
  optionalAuth,
  TicketController.getMyTickets
);

// Authenticated: Join a PacePal pace group (Page 09)
router.post(
  '/pacepals/join',
  requireAuth,
  TicketValidator.validateAssignPacePal,
  TicketController.assignPacePal
);

// Get all tickets for an event (Host/Gate scanner view)
router.get(
  '/event/:eventId',
  TicketController.getEventTickets
);

// Gate scanner endpoints; QR payloads are signed and a successful scan is single-use.
router.get(
  '/verify/:ticketId',
  requireAuth,
  TicketController.verifyTicket
);

router.get(
  '/:id/page',
  TicketController.renderTicketPage
);

// Get single ticket pass by ID
router.get(
  '/:id',
  TicketController.getTicketById
);

// WhatsApp ticket & waiver notification dispatch logging
router.post(
  '/whatsapp-notify',
  TicketController.recordWhatsAppNotification
);

export const ticketRoutes = router;
