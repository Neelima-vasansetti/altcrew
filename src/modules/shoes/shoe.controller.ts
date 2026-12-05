import { Response, NextFunction } from 'express';
import { ShoeService } from './shoe.service';
import { AuthenticatedRequest } from '../../middlewares/auth.middleware';
import { AuthService } from '../auth/auth.service';

export class ShoeController {
  /**
   * GET /api/v1/shoes
   * Athlete Shoe Locker & Odometers (Page 16)
   */
  static async getShoes(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      let userId = req.user?.sub;
      if (!userId) {
        const guest = await AuthService.getOrCreateGuestUser();
        userId = guest.id;
      }
      const shoes = await ShoeService.getUserShoes(userId);
      res.status(200).json({
        success: true,
        data: { shoes, count: shoes.length },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/shoes
   * Add Shoe Pair to Locker (Page 17)
   */
  static async addShoe(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      let user = req.user ? await AuthService.getUserProfile(req.user.sub, req.user) : null;
      if (!user) {
        user = await AuthService.getOrCreateGuestUser();
      }
      const shoe = await ShoeService.addShoe(req.body, user);
      res.status(201).json({
        success: true,
        data: { shoe },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PUT /api/v1/shoes/:id/current
   * Set primary running shoe
   */
  static async setCurrentShoe(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      let user = req.user ? await AuthService.getUserProfile(req.user.sub, req.user) : null;
      if (!user) {
        user = await AuthService.getOrCreateGuestUser();
      }
      await ShoeService.setCurrentShoe(id, user);
      res.status(200).json({
        success: true,
        data: { message: 'Primary running pair updated.' },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/shoes/:id/runs
   * Log mileage & update odometer
   */
  static async logRun(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      let user = req.user ? await AuthService.getUserProfile(req.user.sub, req.user) : null;
      if (!user) {
        user = await AuthService.getOrCreateGuestUser();
      }
      const updatedShoe = await ShoeService.logRun(id, req.body, user);
      res.status(200).json({
        success: true,
        data: { shoe: updatedShoe },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * DELETE /api/v1/shoes/:id
   * Remove shoe from locker
   */
  static async deleteShoe(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      let user = req.user ? await AuthService.getUserProfile(req.user.sub, req.user) : null;
      if (!user) {
        user = await AuthService.getOrCreateGuestUser();
      }
      await ShoeService.deleteShoe(id, user);
      res.status(200).json({
        success: true,
        data: { message: 'Shoe removed from locker.' },
      });
    } catch (error) {
      next(error);
    }
  }
}
