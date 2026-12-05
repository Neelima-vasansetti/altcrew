import { app } from './app';
import { ENV } from './config/env.config';
import { DatabaseService } from './database/db.service';
import { MediaStorageService } from './modules/albums/media-storage.service';
import { AuthService } from './modules/auth/auth.service';
import { EventService } from './modules/events/event.service';
import { TicketService } from './modules/tickets/ticket.service';
import { CommunityService } from './modules/communities/community.service';

// Initialize persistence & storage layers
DatabaseService.init()
  .then(() => Promise.all([AuthService.init(), EventService.init(), TicketService.init(), CommunityService.init()]))
  .catch((err) => console.error('[INIT] DB Service init error:', err));
MediaStorageService.init().catch((err) => console.error('[INIT] Media Storage init error:', err));

const server = app.listen(ENV.PORT, '0.0.0.0', () => {
  console.log(`===============================================`);
  console.log(`🚀 AltCrew Backend Server running`);
  console.log(`📡 Port: ${ENV.PORT}`);
  console.log(`🌍 Environment: ${ENV.NODE_ENV}`);
  console.log(`🛡️  Security Layers Active:`);
  console.log(`   - [L1] Helmet HTTP Security Headers (CSP, HSTS, XSS)`);
  console.log(`   - [L2] Anti-Brute-Force Rate Limiting (IP + Contact keyed)`);
  console.log(`   - [L3] Salted SHA-256 OTP & Timing-Safe Equivalence`);
  console.log(`   - [L4] JWT RS/HS256 Bearer Sessions + Token Revocation`);
  console.log(`   - [L5] Haversine Spatial Sorting (Closest-First Invariant)`);
  console.log(`   - [L6] Tamper-Proof HMAC-SHA256 Ticket QR Cryptography`);
  console.log(`   - [L7] Digital Signature Non-Repudiation (SHA-256 Digest)`);
  console.log(`   - [L8] Single-Use Gate Check-in & Idempotent Sync`);
  console.log(`   - [L9] Time-Bounded Flash Vault TTL (24-Hour Expiry)`);
  console.log(`   - [L10] Athlete Roster Anonymity (nameVisibility Masking)`);
  console.log(`   - [L11] Volunteer Scanner PIN Authentication (Argon2/Salted Hash)`);
  console.log(`📦 Modules Mounted:`);
  console.log(`   - /api/v1/auth        (Authentication: Pages 01-03)`);
  console.log(`   - /api/v1/events      (Discovery & Events: Pages 04-07)`);
  console.log(`   - /api/v1/tickets     (Booking & Tickets: Pages 08-11)`);
  console.log(`   - /api/v1/waivers     (Digital Waivers: Pages 09b, 13)`);
  console.log(`   - /api/v1/checkin     (Live Gate & Offline Queue: Page 12)`);
  console.log(`   - /api/v1/albums      (Flash Albums: Pages 14-15)`);
  console.log(`   - /api/v1/shoes       (Locker & Mileage: Pages 16-17)`);
  console.log(`   - /api/v1/communities (Communities & Staff Admin: Pages 18-26)`);
  console.log(`===============================================`);
});

// Graceful shutdown handling
process.on('SIGTERM', () => {
  console.log('SIGTERM signal received: closing HTTP server');
  server.close(async () => {
    await DatabaseService.close();
    console.log('HTTP server closed');
  });
});

process.on('SIGINT', () => {
  console.log('SIGINT signal received: closing HTTP server');
  server.close(async () => {
    await DatabaseService.close();
    console.log('HTTP server closed');
  });
});

// Process-Level Crash Protection: Unhandled Promise Rejections
process.on('unhandledRejection', (reason: any) => {
  console.error('[CRITICAL] Process-level unhandled promise rejection caught:', reason);
});

// Process-Level Crash Protection: Uncaught Exceptions
process.on('uncaughtException', (err: Error) => {
  console.error('[FATAL] Process-level uncaught exception caught:', err);
  server.close(() => {
    process.exit(1);
  });
});
