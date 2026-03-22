import path from 'path';
import { promises as fs } from 'fs';
import nodemailer, { Transporter } from 'nodemailer';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';

const INVITE_TOKEN_SECRET = process.env.INVITE_TOKEN_SECRET || crypto.randomBytes(32).toString('hex');
const INVITE_TOKEN_EXPIRY = '7d';

export interface InviteMailPayload {
  to: string;
  inviteeName: string;
  projectName: string;
  role: 'admin' | 'developer' | 'viewer';
  inviterName: string;
  acceptUrl?: string;
}

export interface InviteMailResult {
  delivered: boolean;
  mode: 'smtp' | 'mock';
  messageId?: string;
  previewPath?: string;
}

function generateSignedInviteUrl(baseUrl: string, payload: InviteMailPayload): string {
  const token = jwt.sign(
    {
      to: payload.to,
      role: payload.role,
      projectName: payload.projectName,
    },
    INVITE_TOKEN_SECRET,
    { algorithm: 'HS256', expiresIn: INVITE_TOKEN_EXPIRY }
  );
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}token=${encodeURIComponent(token)}`;
}

class InviteMailerService {
  private readonly transporter?: Transporter;
  private readonly fromAddress: string;
  private readonly requireDelivery: boolean;
  private readonly defaultAcceptUrl: string;

  constructor() {
    const smtpHost = process.env.INVITE_SMTP_HOST;
    const smtpPortRaw = Number(process.env.INVITE_SMTP_PORT || '587');
    const smtpPort = Number.isFinite(smtpPortRaw) && smtpPortRaw > 0 ? Math.floor(smtpPortRaw) : 587;
    const secure = String(process.env.INVITE_SMTP_SECURE || '').toLowerCase() === 'true';
    const user = process.env.INVITE_SMTP_USER;
    const pass = process.env.INVITE_SMTP_PASS;
    this.fromAddress = process.env.INVITE_EMAIL_FROM || 'teamwork-noreply@local';
    this.requireDelivery = String(process.env.INVITE_EMAIL_REQUIRED || '').toLowerCase() === 'true';
    this.defaultAcceptUrl = process.env.INVITE_ACCEPT_URL || 'https://office.teamwork.local/invite';

    if (smtpHost) {
      this.transporter = nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure,
        auth: user ? { user, pass } : undefined,
      });
    }
  }

  async sendInvite(payload: InviteMailPayload): Promise<InviteMailResult> {
    const baseAcceptUrl = payload.acceptUrl || this.defaultAcceptUrl;
    // Generate a signed JWT token URL instead of using plain URL
    const acceptUrl = generateSignedInviteUrl(baseAcceptUrl, payload);
    const roleLabel =
      payload.role === 'admin' ? '管理员' : payload.role === 'developer' ? '开发者' : '访客';
    const subject = `[TeamWork] 项目邀请: ${payload.projectName}`;
    const text = [
      `你好，${payload.inviteeName}：`,
      '',
      `${payload.inviterName} 邀请你加入 TeamWork 项目「${payload.projectName}」。`,
      `平台角色：${roleLabel}`,
      '',
      `请通过以下地址完成加入：${acceptUrl}`,
      '',
      '此邮件由 TeamWork 平台自动发送。',
    ].join('\n');

    if (this.transporter) {
      try {
        const info = await this.transporter.sendMail({
          from: this.fromAddress,
          to: payload.to,
          subject,
          text,
        });
        return {
          delivered: true,
          mode: 'smtp',
          messageId: info.messageId,
        };
      } catch (error) {
        if (this.requireDelivery) {
          throw error;
        }
      }
    }

    const outboxDir = path.resolve(process.cwd(), '.runtime', 'invite-outbox');
    await fs.mkdir(outboxDir, { recursive: true });
    const safeEmail = payload.to.replace(/[^a-zA-Z0-9@._-]/g, '_');
    const filename = `${new Date().toISOString().replace(/[:.]/g, '-')}-${safeEmail}.txt`;
    const previewPath = path.join(outboxDir, filename);
    await fs.writeFile(
      previewPath,
      [`From: ${this.fromAddress}`, `To: ${payload.to}`, `Subject: ${subject}`, '', text].join('\n'),
      'utf-8'
    );

    return {
      delivered: false,
      mode: 'mock',
      previewPath,
    };
  }
}

export const inviteMailer = new InviteMailerService();
