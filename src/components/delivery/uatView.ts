/** A time as the page shows it, or nothing when the API sent none. */
export function when(value?: string): string {
  return value ? new Date(value).toLocaleString('zh-CN') : '';
}

/** The look of the UAT page's native selects. */
export const selectClass = 'h-10 rounded-md border border-[#474951] bg-[#1f2129] px-3 text-sm text-white';
