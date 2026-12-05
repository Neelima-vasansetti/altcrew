import { Request, Response, NextFunction } from 'express';
import { CommunityService } from './community.service';
import { AuthenticatedRequest } from '../../middlewares/auth.middleware';
import { AuthService } from '../auth/auth.service';

export class CommunityController {
  /**
   * GET /api/v1/communities
   */
  static async getCommunities(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const list = await CommunityService.getCommunities();
      res.status(200).json({
        success: true,
        data: { communities: list },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/communities/:id
   */
  static async getCommunityById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const comm = await CommunityService.getCommunityById(id);
      res.status(200).json({
        success: true,
        data: { community: comm },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/communities
   */
  static async createCommunity(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      let user;
      if (req.user?.sub) {
        user = await AuthService.getUserProfile(req.user.sub, req.user);
      } else {
        const phone = req.body.hostPhone || req.body.phone || req.body.contact;
        const name = req.body.hostName || req.body.name || req.body.creatorName || 'Host Captain';
        user = await AuthService.getOrCreateGuestUser(phone, name);
      }
      const comm = await CommunityService.createCommunity(req.body, user);
      res.status(201).json({
        success: true,
        data: { community: { ...comm, isHost: true, isJoined: true } },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/communities/:id/join
   */
  static async toggleJoin(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      let user;
      if (req.user?.sub) {
        user = await AuthService.getUserProfile(req.user.sub, req.user);
      } else {
        const phone = req.body?.phone || req.headers['x-guest-phone'] as string;
        const name = req.body?.name || req.headers['x-guest-name'] as string || 'Community Athlete';
        user = await AuthService.getOrCreateGuestUser(phone, name);
      }
      const result = await CommunityService.toggleJoin(id, user);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/communities/:id/staff
   * Assign staff member with hashed scanner PIN (Pages 24 & 25)
   */
  static async addStaffMember(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const user = await AuthService.getUserProfile(req.user!.sub, req.user);
      const staff = await CommunityService.addStaffMember(id, req.body, user);
      res.status(201).json({
        success: true,
        data: { staff },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/communities/verify-pin
   * Volunteer field scanner login without full organiser credentials (Page 23)
   */
  static async verifyStaffPin(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await CommunityService.verifyStaffPin(req.body);
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/communities/:id/announcements
   */
  static async createAnnouncement(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const user = await AuthService.getUserProfile(req.user!.sub, req.user);
      const ann = await CommunityService.createAnnouncement(id, req.body, user);
      res.status(201).json({
        success: true,
        data: { announcement: ann },
      });
    } catch (error) {
      next(error);
    }
  }
}
