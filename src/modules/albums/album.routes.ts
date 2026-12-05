import { Router } from 'express';
import { AlbumController } from './album.controller';
import { AlbumValidator } from './album.validator';
import { requireAuth } from '../../middlewares/auth.middleware';

const router = Router();

// Retrieve 24-hour Flash Album photos & countdown
router.get(
  '/:eventId',
  AlbumController.getAlbum
);

// Authenticated: Upload batch of up to 5 photos during vault window
router.post(
  '/:eventId/upload',
  requireAuth,
  AlbumValidator.validateUploadBatch,
  AlbumController.uploadPhotos
);

// Authenticated: Smart photo discovery using reference selfie / gallery image
router.post(
  '/:eventId/find-my-photos',
  requireAuth,
  AlbumController.findMyPhotos
);

// Authenticated: Delete photo (owner or organiser moderation)
router.delete(
  '/:eventId/photos/:photoId',
  requireAuth,
  AlbumController.deletePhoto
);

export const albumRoutes = router;
