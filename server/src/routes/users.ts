import { Router, Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse } from '../types';

const router = Router();

// Get all users
router.get('/', (req: AuthRequest, res: Response) => {
  try {
    const users = store.getUsers();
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
      data: user,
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
      data: user,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch user',
    } as ApiResponse);
  }
});

export default router;
