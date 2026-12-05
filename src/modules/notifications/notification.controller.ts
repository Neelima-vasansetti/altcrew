import { Request, Response } from 'express';
import { notificationService } from './notification.service';
import { PushNotificationService } from './push.service';

export class NotificationController {
  static getNotifications(req: Request, res: Response) {
    const userId = (req as any).user?.sub || (req as any).user?.id;
    const list = notificationService.getNotifications(userId);
    res.json({
      success: true,
      data: list,
      unreadCount: list.filter((n) => !n.read).length,
    });
  }

  static createNotification(req: Request, res: Response) {
    const item = req.body;
    const userId = (req as any).user?.sub || (req as any).user?.id;
    const created = notificationService.addNotification({
      ...item,
      userId,
    });
    res.status(201).json({
      success: true,
      data: created,
    });
  }

  static markAsRead(req: Request, res: Response) {
    const { id } = req.params;
    notificationService.markAsRead(id);
    res.json({
      success: true,
      message: 'Marked as read',
    });
  }

  static markAllAsRead(req: Request, res: Response) {
    const userId = (req as any).user?.sub || (req as any).user?.id;
    notificationService.markAllAsRead(userId);
    res.json({
      success: true,
      message: 'All marked as read',
    });
  }

  /**
   * Registers an Expo Push token for background/lock-screen event alerts.
   */
  static async registerPushToken(req: Request, res: Response) {
    const userId = (req as any).user?.sub || (req as any).user?.id || req.body.userId || 'usr_athlete_1';
    const { token, deviceType } = req.body;

    if (!token) {
      return res.status(400).json({
        success: false,
        error: { code: 'TOKEN_REQUIRED', message: 'Token is required' },
      });
    }

    try {
      const saved = await PushNotificationService.registerToken(userId, token, deviceType);
      res.json({ success: true, data: saved });
    } catch (e: any) {
      res.status(500).json({ success: false, error: { message: e?.message } });
    }
  }
}
