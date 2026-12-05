import express, { Application, Request, Response } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { ENV } from './config/env.config';
import { generalLimiter } from './middlewares/rateLimiter';
import { errorHandler } from './middlewares/errorHandler';
import { authRoutes } from './modules/auth/auth.routes';
import { eventRoutes } from './modules/events/event.routes';
import { ticketRoutes } from './modules/tickets/ticket.routes';
import { waiverRouter, checkinRouter } from './modules/checkin-waivers/checkin-waivers.routes';
import { albumRoutes } from './modules/albums/album.routes';
import { shoeRoutes } from './modules/shoes/shoe.routes';
import { communityRoutes } from './modules/communities/community.routes';
import { notificationRoutes } from './modules/notifications/notification.routes';
import { paymentRoutes } from './modules/payments/payment.routes';

const app: Application = express();

/**
 * 1. Security Headers Layer (Helmet)
 */
app.use(helmet());

/**
 * 2. Cross-Origin Resource Sharing (CORS) Layer
 */
app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile native apps, curl, Postman)
      if (!origin) return callback(null, true);
      // Allow in development mode or match common dev/mobile patterns
      if (
        ENV.NODE_ENV === 'development' ||
        ENV.CORS.ALLOWED_ORIGINS.includes('*') ||
        ENV.CORS.ALLOWED_ORIGINS.includes(origin) ||
        origin.startsWith('http://localhost') ||
        origin.startsWith('http://192.168.') ||
        origin.startsWith('http://10.') ||
        origin.startsWith('http://172.') ||
        origin.includes('exp.direct') ||
        origin.includes('ngrok') ||
        origin.startsWith('exp://')
      ) {
        return callback(null, true);
      }
      return callback(new Error('Blocked by CORS policy'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Razorpay-Signature'],
  })
);

// Preserve the exact bytes for Razorpay's webhook HMAC signature check.
app.use('/api/v1/payments/webhook', express.raw({ type: 'application/json' }));

/**
 * 3. Request Body Parsing & Payload Limiting (Supports High-Res Photo Ingestion)
 */
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

/**
 * Static Media Serving Layer (/uploads)
 */
app.use('/uploads', express.static(ENV.STORAGE.UPLOAD_DIR));

app.set('trust proxy', 1);


/**
 * 4. General Application Rate Limiting
 */

app.get('/api/health', (req: Request, res: Response) => {
  res.status(200).json({
    status: 'ok',
    service: 'altcrew-backend',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

/**
 * 5. Health Check Endpoint
 */

app.use(generalLimiter);

/**
 * 6. Module Routes
 */
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/events', eventRoutes);
app.use('/api/v1/tickets', ticketRoutes);
app.use('/api/v1/waivers', waiverRouter);
app.use('/api/v1/checkin', checkinRouter);
app.use('/api/v1/albums', albumRoutes);
app.use('/api/v1/shoes', shoeRoutes);
app.use('/api/v1/communities', communityRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/payments', paymentRoutes);

/**
 * 7. 404 Catch-All Route
 */
app.use((req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: `The endpoint [${req.method} ${req.url}] was not found on this server.`,
    },
  });
});

/**
 * 8. Centralized Error Handling Layer
 */
app.use(errorHandler);

export { app };
