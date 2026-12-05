import { Router } from 'express';
import { ShoeController } from './shoe.controller';
import { ShoeValidator } from './shoe.validator';
import { requireAuth, optionalAuth } from '../../middlewares/auth.middleware';

const router = Router();

router.get('/', optionalAuth, ShoeController.getShoes);
router.post('/', optionalAuth, ShoeValidator.validateAddShoe, ShoeController.addShoe);
router.put('/:id/current', optionalAuth, ShoeController.setCurrentShoe);
router.post('/:id/runs', optionalAuth, ShoeValidator.validateLogRun, ShoeController.logRun);
router.delete('/:id', optionalAuth, ShoeController.deleteShoe);

export const shoeRoutes = router;
