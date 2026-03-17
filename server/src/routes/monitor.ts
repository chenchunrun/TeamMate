import { Router, Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { store } from '../services/store';
import { ApiResponse } from '../types';

const router = Router();

// Get dashboard stats
router.get('/dashboard', (req: AuthRequest, res: Response) => {
  try {
    const stats = store.getDashboardStats();
    res.json({
      success: true,
      data: stats,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch dashboard stats',
    } as ApiResponse);
  }
});

// Get app metrics
router.get('/metrics/:deploymentId', (req: AuthRequest, res: Response) => {
  try {
    const metrics = store.getAppMetrics(req.params.deploymentId);
    if (!metrics) {
      return res.status(404).json({
        success: false,
        error: 'Deployment not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      data: metrics,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch metrics',
    } as ApiResponse);
  }
});

// Get activity logs
router.get('/activities', (req: AuthRequest, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 20;
    const logs = store.getActivityLogs(limit);
    res.json({
      success: true,
      data: logs,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch activity logs',
    } as ApiResponse);
  }
});

// Get notifications
router.get('/notifications', (req: AuthRequest, res: Response) => {
  try {
    const notifications = store.getNotifications();
    res.json({
      success: true,
      data: notifications,
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to fetch notifications',
    } as ApiResponse);
  }
});

// Mark notification as read
router.post('/notifications/:id/read', (req: AuthRequest, res: Response) => {
  try {
    const success = store.markNotificationAsRead(req.params.id);
    if (!success) {
      return res.status(404).json({
        success: false,
        error: 'Notification not found',
      } as ApiResponse);
    }
    res.json({
      success: true,
      message: 'Notification marked as read',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to mark notification as read',
    } as ApiResponse);
  }
});

// Clear all notifications
router.post('/notifications/clear', (req: AuthRequest, res: Response) => {
  try {
    store.clearNotifications();
    res.json({
      success: true,
      message: 'All notifications cleared',
    } as ApiResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to clear notifications',
    } as ApiResponse);
  }
});

export default router;
