import { Router } from 'express';
import { NotificationController } from './notification.controller';
import { optionalAuth } from '../../middlewares/auth.middleware';

const router = Router();
router.use(optionalAuth);

router.get('/', NotificationController.getNotifications);
router.post('/', NotificationController.createNotification);
router.post('/push-token', NotificationController.registerPushToken);
router.put('/read-all', NotificationController.markAllAsRead);
router.put('/:id/read', NotificationController.markAsRead);

export const notificationRoutes = router;
