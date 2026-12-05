import { Request, Response, NextFunction } from 'express';
import { EventService } from './event.service';
import { AuthenticatedRequest } from '../../middlewares/auth.middleware';
import { AuthService } from '../auth/auth.service';

export class EventController {
  /**
   * GET /api/v1/events
   * Discovery feed & spatial distance filtering (Pages 04 & 05)
   */
  static async getEvents(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const filters = {
        activity: req.query.activity as any,
        dateFilter: req.query.dateFilter as any,
        maxDistanceKm: req.query.maxDistanceKm ? parseFloat(req.query.maxDistanceKm as string) : undefined,
        level: req.query.level as string,
        search: req.query.search as string,
        userLat: req.query.userLat ? parseFloat(req.query.userLat as string) : undefined,
        userLng: req.query.userLng ? parseFloat(req.query.userLng as string) : undefined,
      };

      const events = await EventService.getEvents(filters);
      res.status(200).json({
        success: true,
        data: { events, count: events.length },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/events/:id
   * Single event details & waiver rules (Page 06)
   */
  static async getEventById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const event = await EventService.getEventById(id);
      res.status(200).json({
        success: true,
        data: { event },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/events
   * Create event (Organiser only)
   */
  static async createEvent(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const hostUser = req.user
        ? await AuthService.getUserProfile(req.user.sub, req.user)
        : await AuthService.getOrCreateGuestUser(req.body.hostPhone, req.body.hostName || 'Organiser');
      const created = await EventService.createEvent(req.body, hostUser);
      res.status(201).json({
        success: true,
        data: { event: created },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/events/:id/chat
   * Event discussion messages (Page 07)
   */
  static async getEventChat(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const messages = await EventService.getEventChatMessages(id);
      res.status(200).json({
        success: true,
        data: { messages },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/events/:id/chat
   * Post message in event chat (Page 07, Authenticated attendees/organisers)
   */
  static async postChatMessage(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const user = await AuthService.getUserProfile(req.user!.sub);
      const message = await EventService.postChatMessage(id, req.body, user);
      res.status(201).json({
        success: true,
        data: { message },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/v1/events/:id
   * Update event details, date, time, location, pricing, capacity, or status
   */
  static async updateEvent(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const user = req.user ? await AuthService.getUserProfile(req.user.sub, req.user) : undefined;
      const updated = await EventService.updateEvent(id, req.body, user);
      res.status(200).json({
        success: true,
        data: { event: updated },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/events/:id/cancel
   * Cancel an event
   */
  static async cancelEvent(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const user = req.user ? await AuthService.getUserProfile(req.user.sub, req.user) : undefined;
      const cancelled = await EventService.cancelEvent(id, user);
      res.status(200).json({
        success: true,
        data: { event: cancelled },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * DELETE /api/v1/events/:id
   * Permanently delete an event
   */
  static async deleteEvent(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      await EventService.deleteEvent(id);
      res.status(200).json({
        success: true,
        message: `Event '${id}' has been permanently deleted.`,
      });
    } catch (error) {
      next(error);
    }
  }
}
