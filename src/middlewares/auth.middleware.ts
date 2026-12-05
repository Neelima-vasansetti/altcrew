import { Request, Response, NextFunction } from 'express';
import { JwtUtil, DecodedToken } from '../utils/jwt.util';

export interface AuthenticatedRequest extends Request {
  user?: DecodedToken;
  rawToken?: string;
}

// In-memory token revocation registry (for logouts / account deletions before DB schemas are added)
export const revokedTokens = new Set<string>();

export const requireAuth = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'Missing or malformed Authorization header. Expected Bearer token.',
        },
      });
      return;
    }

    const token = authHeader.split(' ')[1];

    if (revokedTokens.has(token)) {
      res.status(401).json({
        success: false,
        error: {
          code: 'TOKEN_REVOKED',
          message: 'The session has been revoked. Please sign in again.',
        },
      });
      return;
    }

    const decoded = JwtUtil.verifyAccessToken(token);
    req.user = decoded;
    req.rawToken = token;
    next();
  } catch (error: any) {
    const isExpired = error.name === 'TokenExpiredError';
    res.status(401).json({
      success: false,
      error: {
        code: isExpired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
        message: isExpired
          ? 'Access token has expired. Please refresh your session.'
          : 'Failed to authenticate token.',
      },
    });
  }
};

export const optionalAuth = (
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void => {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1];
      if (!revokedTokens.has(token)) {
        const decoded = JwtUtil.verifyAccessToken(token);
        req.user = decoded;
        req.rawToken = token;
      }
    }
  } catch {
    // Ignore invalid/expired tokens in optionalAuth
  }
  next();
};
