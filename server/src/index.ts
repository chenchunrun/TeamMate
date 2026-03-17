import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// Import routes
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import environmentRoutes from './routes/environments';
import imageRoutes from './routes/images';
import deploymentRoutes from './routes/deployments';
import monitorRoutes from './routes/monitor';
import permissionRoutes from './routes/permissions';
import harborRoutes from './routes/harbor';
import k8sRoutes from './routes/k8s';

// Import middleware
import { errorHandler } from './middleware/errorHandler';
import { authMiddleware } from './middleware/auth';

dotenv.config();

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

const PORT = process.env.PORT || 3001;

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https:'],
    },
  },
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
  message: { error: 'Too many requests, please try again later.' },
});
app.use('/api/', limiter);

// CORS configuration
app.use(cors({
  origin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());
app.use(compression());

// Logging middleware
app.use(morgan('combined'));

// Health check endpoint
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    version: process.env.npm_package_version || '1.0.0',
  });
});

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/users', authMiddleware, userRoutes);
app.use('/api/environments', authMiddleware, environmentRoutes);
app.use('/api/images', authMiddleware, imageRoutes);
app.use('/api/deployments', authMiddleware, deploymentRoutes);
app.use('/api/monitor', authMiddleware, monitorRoutes);
app.use('/api/permissions', authMiddleware, permissionRoutes);
app.use('/api/harbor', authMiddleware, harborRoutes);
app.use('/api/k8s', authMiddleware, k8sRoutes);

// WebSocket connection for real-time updates
interface WSClient {
  ws: WebSocket;
  userId?: string;
  subscriptions: Set<string>;
}

const clients = new Set<WSClient>();

wss.on('connection', (ws) => {
  const client: WSClient = { ws, subscriptions: new Set() };
  clients.add(client);

  console.log('WebSocket client connected');

  ws.on('message', (message: string) => {
    try {
      const data = JSON.parse(message);

      switch (data.type) {
        case 'subscribe':
          if (Array.isArray(data.channels)) {
            data.channels.forEach((channel: string) => client.subscriptions.add(channel));
          }
          break;
        case 'unsubscribe':
          if (Array.isArray(data.channels)) {
            data.channels.forEach((channel: string) => client.subscriptions.delete(channel));
          }
          break;
        case 'auth':
          client.userId = data.userId;
          break;
      }
    } catch (error) {
      console.error('WebSocket message error:', error);
    }
  });

  ws.on('close', () => {
    clients.delete(client);
    console.log('WebSocket client disconnected');
  });

  // Send initial connection message
  ws.send(JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() }));
});

// Broadcast function for real-time updates
export function broadcast(channel: string, data: any) {
  const message = JSON.stringify({ channel, data, timestamp: new Date().toISOString() });
  clients.forEach((client) => {
    if (client.subscriptions.has(channel) && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(message);
    }
  });
}

// Error handling middleware
app.use(errorHandler);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not Found', path: req.path });
});

// Start server only if not in test mode
if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    console.log(`📡 WebSocket server ready`);
    console.log(`🏥 Health check: http://localhost:${PORT}/health`);
  });
}

export { app, server, wss };
