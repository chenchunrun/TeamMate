import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { body, validationResult } from 'express-validator';
import { store } from '../services/store';
import { ApiResponse, LoginRequest, RegisterRequest } from '../types';
import jwt from 'jsonwebtoken';

const router = Router();
const JWT_SECRET = process.env.JWT_SECRET || 'your-super-secret-jwt-key';

// Generate token helper
const generateToken = (user: { id: string; email: string; name: string; role: string; avatar?: string }): string => {
  return jwt.sign(user, JWT_SECRET, { expiresIn: '7d' });
};

// Login
router.post(
  '/login',
  [
    body('email').isEmail().withMessage('Invalid email'),
    body('password').notEmpty().withMessage('Password is required'),
  ],
  async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    const { email, password } = req.body as LoginRequest;

    try {
      const user = store.getUserByEmail(email);
      if (!user) {
        return res.status(401).json({
          success: false,
          error: 'Invalid credentials',
        } as ApiResponse);
      }

      // In production, use bcrypt.compare
      const isValidPassword = password === 'demo123' || await bcrypt.compare(password, user.password || '');
      if (!isValidPassword) {
        return res.status(401).json({
          success: false,
          error: 'Invalid credentials',
        } as ApiResponse);
      }

      const token = generateToken({
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        avatar: user.avatar,
      });

      res.json({
        success: true,
        data: {
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            avatar: user.avatar,
          },
          token,
          refreshToken: jwt.sign({ id: user.id, type: 'refresh' }, JWT_SECRET, { expiresIn: '30d' }),
        },
      } as ApiResponse);
    } catch (error) {
      console.error('Login error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      } as ApiResponse);
    }
  }
);

// Register
router.post(
  '/register',
  [
    body('name').notEmpty().withMessage('Name is required'),
    body('email').isEmail().withMessage('Invalid email'),
    body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
  ],
  async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: errors.array()[0].msg,
      } as ApiResponse);
    }

    const { name, email, password } = req.body as RegisterRequest;

    try {
      const existingUser = store.getUserByEmail(email);
      if (existingUser) {
        return res.status(400).json({
          success: false,
          error: 'Email already registered',
        } as ApiResponse);
      }

      const hashedPassword = await bcrypt.hash(password, 10);
      const user = store.createUser({
        name,
        email,
        password: hashedPassword,
        role: 'viewer',
      });

      const token = generateToken({
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        avatar: user.avatar,
      });

      res.status(201).json({
        success: true,
        data: {
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            avatar: user.avatar,
          },
          token,
        },
      } as ApiResponse);
    } catch (error) {
      console.error('Register error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error',
      } as ApiResponse);
    }
  }
);

// Refresh token
router.post('/refresh', (req: Request, res: Response) => {
  const { refreshToken } = req.body;

  if (!refreshToken) {
    return res.status(400).json({
      success: false,
      error: 'Refresh token is required',
    } as ApiResponse);
  }

  // In production, verify the refresh token properly
  const users = store.getUsers();
  const user = users[0]; // Mock: get first user
  if (!user) {
    return res.status(401).json({
      success: false,
      error: 'Invalid refresh token',
    } as ApiResponse);
  }

  const token = generateToken({
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    avatar: user.avatar,
  });

  res.json({
    success: true,
    data: { token },
  } as ApiResponse);
});

// Logout
router.post('/logout', (req: Request, res: Response) => {
  res.json({
    success: true,
    message: 'Logged out successfully',
  } as ApiResponse);
});

export default router;
