import type { User } from '@/types';

export const WRITE_PERMISSION_HINT = '当前账号为只读角色，写操作已禁用。';

export function canManagePlatform(user: User | null) {
  return user?.role === 'admin' || user?.role === 'developer';
}

export function isAdmin(user: User | null) {
  return user?.role === 'admin';
}
