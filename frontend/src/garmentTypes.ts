export type MaskType = 'upper' | 'lower' | 'overall'
export type GarmentFilter = 'all' | MaskType

export interface Garment {
  id: string
  name: string
  image: string
  maskType: MaskType
  tags: string[]
  originalPrice: number | null
  salePrice: number | null
  discountLabel: string
  discountPeriod: string
  createdAt: number
}

export interface ApiGarment {
  id: string
  name: string
  mask_type: MaskType
  image: string
  tags?: string[]
  original_price?: number | null
  sale_price?: number | null
  discount_label?: string
  discount_period?: string
  created_at?: number
}

export const API_BASE =
  (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') ||
  'http://localhost:8000'

export const WARDROBE_SYNC_CHANNEL = 'mirrorfit-wardrobe-sync'

export const MASK_OPTIONS: { value: MaskType; label: string }[] = [
  { value: 'upper', label: '上装' },
  { value: 'lower', label: '下装' },
  { value: 'overall', label: '全身/套装/连衣裙' },
]

export const MASK_SHORT_LABELS: Record<MaskType, string> = {
  upper: '上装',
  lower: '下装',
  overall: '全身/套装/连衣裙',
}

export const FILTER_OPTIONS: { value: GarmentFilter; label: string }[] = [
  { value: 'all', label: '全部款式' },
  { value: 'upper', label: '上装' },
  { value: 'lower', label: '下装' },
  { value: 'overall', label: '全身/套装/连衣裙' },
]

export const PRESET_TAGS = ['新品', '热销', '店长推荐', '限时折扣', '限量款', '本季主推']

export const QUICK_DISCOUNTS: { label: string; factor: number }[] = [
  { label: '9折', factor: 0.9 },
  { label: '8.5折', factor: 0.85 },
  { label: '8折', factor: 0.8 },
  { label: '7折', factor: 0.7 },
  { label: '5折', factor: 0.5 },
]

export function mapApiGarment(item: ApiGarment): Garment {
  const validType: MaskType =
    item.mask_type === 'lower' || item.mask_type === 'overall' ? item.mask_type : 'upper'
  return {
    id: item.id,
    name: item.name,
    image: item.image.startsWith('http') ? item.image : `${API_BASE}${item.image}`,
    maskType: validType,
    tags: Array.isArray(item.tags) ? item.tags.filter(Boolean) : [],
    originalPrice: typeof item.original_price === 'number' ? item.original_price : null,
    salePrice: typeof item.sale_price === 'number' ? item.sale_price : null,
    discountLabel: item.discount_label ?? '',
    discountPeriod: item.discount_period ?? '',
    createdAt: item.created_at ?? 0,
  }
}

export function formatPrice(val: number | null): string {
  if (val === null || Number.isNaN(val)) return ''
  return Number.isInteger(val) ? `¥${val}` : `¥${val.toFixed(2).replace(/\.?0+$/, '')}`
}

export function getTagTone(tag: string): 'promo' | 'featured' | 'accent' | 'neutral' {
  if (/(折|减|特惠|秒杀|促销|清仓|热销|爆款)/.test(tag)) return 'promo'
  if (/(店长|推荐|主推|限量|精选)/.test(tag)) return 'featured'
  if (/(新|首发|当季)/.test(tag)) return 'accent'
  return 'neutral'
}

export function notifyWardrobeUpdated(): void {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const ch = new BroadcastChannel(WARDROBE_SYNC_CHANNEL)
    ch.postMessage({ type: 'updated', ts: Date.now() })
    ch.close()
  } catch {
    // 忽略跨标签页广播异常
  }
}
