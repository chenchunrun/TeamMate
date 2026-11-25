import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import { body, validationResult } from 'express-validator';
import { AuthRequest, requireRole } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse, User } from '../types';
import { passwordSchema } from '../services/passwordPolicy';
import { revokeUserSessions } from './auth';

const router = Router();

const sanitizeUser = (user: User): Omit<User, 'password'> => {
  const { password, ...safe } = user;
  return safe;
};

// Get all users
router.get('/', requireRole('admin'), (req: AuthRequest, res: Response) => {
  try {
    const users = store.getUsers().map((user) => sanitizeUser(user));
    res.json({
      success: true,
      data: users,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch users',
    } as ApiResponse);
  }
});

// Get current user
router.get('/me', (req: AuthRequest, res: Response) => {
  try {
    const user = store.getUserById(req.user!.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: sanitizeUser(user),
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch user',
    } as ApiResponse);
  }
});

// Get user by ID
router.get('/:id', (req: AuthRequest, res: Response) => {
  try {
    const user = store.getUserById(req.params.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: sanitizeUser(user),
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch user',
    } as ApiResponse);
  }
});

router.put(
  '/me',
  [
    body('name').optional().isLength({ min: 1, max: 100 }).withMessage('Name length must be 1-100'),
    body('email').optional().isEmail().withMessage('Valid email is required'),
    body('avatar').optional().isString().isLength({ min: 1, max: 1024 }).withMessage('Avatar is invalid'),
    body('currentPassword').optional().isString().isLength({ min: 6 }).withMessage('Current password is invalid'),
    body('newPassword').optional().custom((value) => {
      const result = passwordSchema.safeParse(value);
      if (!result.success) {
        throw new Error(result.error.issues[0]?.message || 'Password validation failed');
      }
      return true;
    }),
  ],
  async (req: AuthRequest, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    try {
      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required',
        } as ApiResponse);
      }
      const user = store.getUserById(userId);
      if (!user) {
        return res.status(404).json({
          success: false,
          error: 'User not found',
        } as ApiResponse);
      }

      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : undefined;
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : undefined;
      const avatar = typeof req.body?.avatar === 'string' ? req.body.avatar.trim() : undefined;
      const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : undefined;
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : undefined;

      if (!name && !email && !avatar && !newPassword) {
        return res.status(400).json({
          success: false,
          error: 'No changes provided',
        } as ApiResponse);
      }

      if ((currentPassword && !newPassword) || (!currentPassword && newPassword)) {
        return res.status(400).json({
          success: false,
          error: 'currentPassword 和 newPassword 需要同时提供',
        } as ApiResponse);
      }

      if (email && email !== user.email) {
        const existing = store.getUserByEmail(email);
        if (existing && existing.id !== user.id) {
          return res.status(400).json({
            success: false,
            error: 'Email already registered',
          } as ApiResponse);
        }
      }

      const updatePayload: Partial<typeof user> = {};
      if (name) updatePayload.name = name;
      if (email) updatePayload.email = email;
      if (avatar) updatePayload.avatar = avatar;

      if (currentPassword && newPassword) {
        const valid = await bcrypt.compare(currentPassword, user.password || '');
        if (!valid) {
          return res.status(400).json({
            success: false,
            error: 'Current password is incorrect',
          } as ApiResponse);
        }
        updatePayload.password = await bcrypt.hash(newPassword, 10);
      }

      const updated = store.updateUser(user.id, updatePayload);
      if (!updated) {
        return res.status(404).json({
          success: false,
          error: 'User not found',
        } as ApiResponse);
      }

      if (newPassword) {
        revokeUserSessions(user.id);
      }

      store.addActivityLog({
        userId: user.id,
        userName: updated.name,
        action: '更新个人资料',
        resource: '用户',
        resourceId: user.id,
        details: '更新了个人信息',
        type: 'success',
      });

      return res.json({
        success: true,
        data: sanitizeUser(updated),
      } as ApiResponse);
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: 'Failed to update profile',
      } as ApiResponse);
    }
  }
);

export default router;
