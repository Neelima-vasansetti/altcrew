import { Request, Response, NextFunction } from 'express';

export class AuthValidator {
  /**
   * Sanitizes and normalizes phone numbers (removes spaces, dashes, parentheses).
   */
  static normalizePhone(raw: string): string {
    return raw.replace(/[^0-9+]/g, '');
  }

  /**
   * Normalizes email addresses (lowercased, trimmed).
   */
  static normalizeEmail(raw: string): string {
    return raw.trim().toLowerCase();
  }

  /**
   * Middleware to validate OTP request payload.
   */
  static validateRequestOtp(req: Request, res: Response, next: NextFunction): void {
    const { contact, type } = req.body;

    if (!contact || typeof contact !== 'string') {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_INPUT', message: 'A contact string (phone or email) is required.' },
      });
      return;
    }

    if (!type || !['phone', 'email'].includes(type)) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_INPUT', message: "Type must be either 'phone' or 'email'." },
      });
      return;
    }

    if (type === 'phone') {
      const cleanPhone = AuthValidator.normalizePhone(contact);
      if (cleanPhone.length < 10 || cleanPhone.length > 15) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_PHONE', message: 'Please provide a valid phone number (10-15 digits).' },
        });
        return;
      }
      req.body.contact = cleanPhone;
    } else {
      const cleanEmail = AuthValidator.normalizeEmail(contact);
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(cleanEmail)) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_EMAIL', message: 'Please provide a valid email address.' },
        });
        return;
      }
      req.body.contact = cleanEmail;
    }

    next();
  }

  /**
   * Middleware to validate OTP verification payload.
   */
  static validateVerifyOtp(req: Request, res: Response, next: NextFunction): void {
    const { contact, type, otp } = req.body;

    if (!contact || !type || !otp) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_INPUT', message: 'Contact, type, and otp are all required.' },
      });
      return;
    }

    const cleanOtp = String(otp).trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_OTP_FORMAT', message: 'OTP must be a 6-digit numeric code.' },
      });
      return;
    }

    if (type === 'phone') {
      req.body.contact = AuthValidator.normalizePhone(contact);
    } else {
      req.body.contact = AuthValidator.normalizeEmail(contact);
    }
    req.body.otp = cleanOtp;

    next();
  }

  /**
   * Middleware to validate refresh token payload.
   */
  static validateRefreshToken(req: Request, res: Response, next: NextFunction): void {
    const { refreshToken } = req.body;
    if (!refreshToken || typeof refreshToken !== 'string') {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_INPUT', message: 'A valid refreshToken string is required.' },
      });
      return;
    }
    next();
  }
}
