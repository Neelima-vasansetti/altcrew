import rateLimit from 'express-rate-limit';
import { ENV } from '../config/env.config';

/**
 * General application-wide rate limiter.
 */
export const generalLimiter = rateLimit({
  windowMs: ENV.RATE_LIMIT.WINDOW_MS,
  max: ENV.RATE_LIMIT.MAX_REQUESTS,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many requests from this IP. Please try again later.',
    },
  },
});

/**
 * Strict anti-brute force limiter for requesting OTPs.
 * Throttles by IP and by target contact (phone/email).
 */
export const otpRequestLimiter = rateLimit({
  windowMs: ENV.RATE_LIMIT.OTP_WINDOW_MS,
  max: ENV.RATE_LIMIT.OTP_MAX_REQUESTS,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    // Rate limit both by IP and by target contact if provided
    const contact = req.body?.contact || req.body?.phone || req.body?.email || '';
    return `${req.ip}_${contact}`;
  },
  message: {
    success: false,
    error: {
      code: 'OTP_RATE_LIMITED',
      message: 'Too many OTP requests for this account. Please wait 10 minutes before requesting a new code.',
    },
  },
});
