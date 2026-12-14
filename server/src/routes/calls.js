import { Router } from 'express';
import auth from '../middleware/auth.js';
import CallLog from '../models/CallLog.js';

const router = Router();
router.use(auth);

router.get('/', async (req, res) => {
  const calls = await CallLog.find({
    $and: [
      { $or: [{ caller: req.userId }, { callee: req.userId }, { participants: req.userId }] },
      { status: { $in: ['missed', 'declined', 'cancelled', 'completed'] } }
    ]
  }).populate('caller', 'name avatar').populate('callee', 'name avatar').populate('participants', 'name avatar').populate('chat', 'name isGroup').sort({ startedAt: -1 }).limit(200);
  res.json(calls);
});

export default router;
