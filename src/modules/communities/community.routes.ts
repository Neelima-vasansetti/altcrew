import { Router } from 'express';
import { CommunityController } from './community.controller';
import { CommunityValidator } from './community.validator';
import { requireAuth, optionalAuth } from '../../middlewares/auth.middleware';

const router = Router();

router.get('/', CommunityController.getCommunities);
router.get('/:id', CommunityController.getCommunityById);

// Volunteer field scanner PIN verification (Page 23)
router.post('/verify-pin', CommunityValidator.validateVerifyPin, CommunityController.verifyStaffPin);

// Community creation and interactions
router.post('/', optionalAuth, CommunityValidator.validateCreateCommunity, CommunityController.createCommunity);
router.post('/:id/join', optionalAuth, CommunityController.toggleJoin);
router.post('/:id/staff', requireAuth, CommunityValidator.validateAddStaff, CommunityController.addStaffMember);
router.post('/:id/announcements', requireAuth, CommunityController.createAnnouncement);

export const communityRoutes = router;
