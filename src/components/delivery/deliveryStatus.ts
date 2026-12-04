import type { DeliveryStatus } from '@/types';

const DELIVERY_STATUS_LABEL: Record<DeliveryStatus, string> = {
  building: '构建中',
  pushing: '推送中',
  verifying: '部署与验证中',
  succeeded: '已成功',
  failed: '已失败',
  cancelled: '已取消',
  blocked: '已阻塞',
};

/** The status as the API names it, next to a label a reader can go by. */
export function deliveryStatusLabel(status: DeliveryStatus): string {
  return DELIVERY_STATUS_LABEL[status] || status;
}

/** A delivery in one of these statuses is finished; nothing will move it along again. */
export function isFinishedDelivery(status: DeliveryStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled' || status === 'blocked';
}
