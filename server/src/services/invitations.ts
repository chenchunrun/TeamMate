import { v4 as uuidv4 } from 'uuid';

type InviteRole = 'admin' | 'developer' | 'viewer';

export interface InvitationRecord {
  token: string;
  userId: string;
  inviteeName: string;
  email: string;
  role: InviteRole;
  projectId: string;
  projectName: string;
  inviterName: string;
  createdAt: string;
  expiresAt: string;
  acceptedAt?: string;
}

class InvitationsService {
  private readonly invites = new Map<string, InvitationRecord>();
  private readonly defaultTtlHours = (() => {
    const raw = Number(process.env.INVITE_TTL_HOURS || '72');
    if (!Number.isFinite(raw) || raw <= 0) {
      return 72;
    }
    return Math.floor(raw);
  })();

  create(input: Omit<InvitationRecord, 'token' | 'createdAt' | 'expiresAt' | 'acceptedAt'>) {
    this.cleanupExpired();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.defaultTtlHours * 60 * 60 * 1000).toISOString();
    const record: InvitationRecord = {
      ...input,
      token: uuidv4(),
      createdAt: now.toISOString(),
      expiresAt,
    };
    this.invites.set(record.token, record);
    return { ...record };
  }

  get(token: string) {
    this.cleanupExpired();
    const invite = this.invites.get(token);
    return invite ? { ...invite } : undefined;
  }

  isExpired(invite: InvitationRecord) {
    return new Date(invite.expiresAt).getTime() < Date.now();
  }

  accept(token: string) {
    this.cleanupExpired();
    const invite = this.invites.get(token);
    if (!invite) {
      return { ok: false as const, reason: 'NOT_FOUND' as const };
    }
    if (this.isExpired(invite)) {
      this.invites.delete(token);
      return { ok: false as const, reason: 'EXPIRED' as const };
    }
    if (invite.acceptedAt) {
      return { ok: false as const, reason: 'ALREADY_ACCEPTED' as const };
    }
    invite.acceptedAt = new Date().toISOString();
    this.invites.set(token, invite);
    return { ok: true as const, invite: { ...invite } };
  }

  private cleanupExpired() {
    const now = Date.now();
    for (const [token, invite] of this.invites.entries()) {
      if (new Date(invite.expiresAt).getTime() < now || Boolean(invite.acceptedAt)) {
        this.invites.delete(token);
      }
    }
  }
}

export const invitationsService = new InvitationsService();
