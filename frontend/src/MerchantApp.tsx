import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import {
  API_BASE,
  FILTER_OPTIONS,
  MASK_OPTIONS,
  MASK_SHORT_LABELS,
  PRESET_TAGS,
  QUICK_DISCOUNTS,
  formatPrice,
  getTagTone,
  mapApiGarment,
  notifyWardrobeUpdated,
  type ApiGarment,
  type Garment,
  type GarmentFilter,
  type MaskType,
} from './garmentTypes'
import './MerchantApp.css'

interface FormFields {
  name: string
  maskType: MaskType
  tags: string[]
  customTagInput: string
  originalPrice: string
  salePrice: string
  discountLabel: string
  discountPeriod: string
}

const EMPTY_FORM: FormFields = {
  name: '',
  maskType: 'upper',
  tags: [],
  customTagInput: '',
  originalPrice: '',
  salePrice: '',
  discountLabel: '',
  discountPeriod: '',
}

function parsePriceInput(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  const num = Number(s)
  return Number.isFinite(num) && num >= 0 ? Math.round(num * 100) / 100 : null
}

function MerchantApp() {
  const [garments, setGarments] = useState<Garment[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<GarmentFilter>('all')
  const [search, setSearch] = useState('')
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  // 新增表单状态
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploadPreview, setUploadPreview] = useState<string | null>(null)
  const [createForm, setCreateForm] = useState<FormFields>(EMPTY_FORM)
  const [submitting, setSubmitting] = useState(false)

  // 编辑弹窗状态
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingImage, setEditingImage] = useState<string>('')
  const [editForm, setEditForm] = useState<FormFields>(EMPTY_FORM)
  const [savingEdit, setSavingEdit] = useState(false)

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text })
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    let cancelled = false
    fetch(`${API_BASE}/garments`, { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) throw new Error(`加载失败（${res.status}）`)
        return res.json()
      })
      .then((data: { items?: ApiGarment[] }) => {
        if (!cancelled) {
          setGarments((data.items ?? []).map(mapApiGarment))
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          showToast('err', err instanceof Error ? err.message : '无法连接后端服务')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [showToast])

  useEffect(() => {
    return () => {
      if (uploadPreview) URL.revokeObjectURL(uploadPreview)
    }
  }, [uploadPreview])

  const handleSelectFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (uploadPreview) URL.revokeObjectURL(uploadPreview)
    const previewUrl = URL.createObjectURL(file)
    setUploadFile(file)
    setUploadPreview(previewUrl)
    setCreateForm((prev) => {
      if (prev.name.trim()) return prev
      const cleaned = file.name.replace(/\.(jpg|jpeg|png|webp|bmp)$/i, '')
      return { ...prev, name: cleaned }
    })
  }

  const toggleTag = (
    setter: React.Dispatch<React.SetStateAction<FormFields>>,
    tag: string,
  ) => {
    setter((prev) => {
      const exists = prev.tags.includes(tag)
      if (exists) {
        return { ...prev, tags: prev.tags.filter((t) => t !== tag) }
      }
      if (prev.tags.length >= 8) return prev
      return { ...prev, tags: [...prev.tags, tag] }
    })
  }

  const addCustomTag = (setter: React.Dispatch<React.SetStateAction<FormFields>>) => {
    setter((prev) => {
      const clean = prev.customTagInput.trim().slice(0, 20)
      if (!clean) return prev
      if (prev.tags.includes(clean) || prev.tags.length >= 8) {
        return { ...prev, customTagInput: '' }
      }
      return { ...prev, tags: [...prev.tags, clean], customTagInput: '' }
    })
  }

  const applyQuickDiscount = (
    setter: React.Dispatch<React.SetStateAction<FormFields>>,
    label: string,
    factor: number,
  ) => {
    setter((prev) => {
      const orig = parsePriceInput(prev.originalPrice)
      const calcSale = orig !== null ? String(Math.round(orig * factor * 100) / 100) : prev.salePrice
      return {
        ...prev,
        discountLabel: label,
        salePrice: calcSale,
      }
    })
  }

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!uploadFile) {
      showToast('err', '请先选择要上架的服装图片')
      return
    }
    const cleanName = createForm.name.trim()
    if (!cleanName) {
      showToast('err', '请输入服装名称')
      return
    }

    setSubmitting(true)
    try {
      const form = new FormData()
      form.append('image', uploadFile, uploadFile.name)
      form.append('name', cleanName)
      form.append('mask_type', createForm.maskType)
      form.append('tags', JSON.stringify(createForm.tags))
      form.append('original_price', createForm.originalPrice.trim())
      form.append('sale_price', createForm.salePrice.trim())
      form.append('discount_label', createForm.discountLabel.trim())
      form.append('discount_period', createForm.discountPeriod.trim())

      const res = await fetch(`${API_BASE}/garments`, { method: 'POST', body: form })
      if (!res.ok) {
        let detail = `上架失败（${res.status}）`
        try {
          const errJson = (await res.json()) as { detail?: string }
          if (errJson.detail) detail = errJson.detail
        } catch {
          // 忽略非 JSON 错误体
        }
        throw new Error(detail)
      }
      const data = (await res.json()) as { item: ApiGarment }
      const added = mapApiGarment(data.item)
      setGarments((prev) => [added, ...prev])
      notifyWardrobeUpdated()

      if (uploadPreview) URL.revokeObjectURL(uploadPreview)
      setUploadFile(null)
      setUploadPreview(null)
      setCreateForm(EMPTY_FORM)
      showToast('ok', `已上架「${added.name}」，客户端将自动同步`)
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : '上架服装失败')
    } finally {
      setSubmitting(false)
    }
  }

  const openEditModal = (g: Garment) => {
    setEditingId(g.id)
    setEditingImage(g.image)
    setEditForm({
      name: g.name,
      maskType: g.maskType,
      tags: [...g.tags],
      customTagInput: '',
      originalPrice: g.originalPrice !== null ? String(g.originalPrice) : '',
      salePrice: g.salePrice !== null ? String(g.salePrice) : '',
      discountLabel: g.discountLabel,
      discountPeriod: g.discountPeriod,
    })
  }

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault()
    if (!editingId) return
    const cleanName = editForm.name.trim()
    if (!cleanName) {
      showToast('err', '服装名称不能为空')
      return
    }

    setSavingEdit(true)
    try {
      const res = await fetch(`${API_BASE}/garments/${encodeURIComponent(editingId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cleanName,
          mask_type: editForm.maskType,
          tags: editForm.tags,
          original_price: parsePriceInput(editForm.originalPrice),
          sale_price: parsePriceInput(editForm.salePrice),
          discount_label: editForm.discountLabel.trim(),
          discount_period: editForm.discountPeriod.trim(),
        }),
      })
      if (!res.ok) {
        let detail = `保存失败（${res.status}）`
        try {
          const errJson = (await res.json()) as { detail?: string }
          if (errJson.detail) detail = errJson.detail
        } catch {
          // 忽略非 JSON 错误体
        }
        throw new Error(detail)
      }
      const data = (await res.json()) as { item: ApiGarment }
      const updated = mapApiGarment(data.item)
      setGarments((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      notifyWardrobeUpdated()
      setEditingId(null)
      showToast('ok', `已更新「${updated.name}」，客户端将自动同步`)
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : '更新失败')
    } finally {
      setSavingEdit(false)
    }
  }

  const handleDelete = async (g: Garment) => {
    if (!window.confirm(`确定要下架并删除「${g.name}」吗？删除后客户端也会同步移除。`)) return
    try {
      const res = await fetch(`${API_BASE}/garments/${encodeURIComponent(g.id)}`, {
        method: 'DELETE',
      })
      if (!res.ok) throw new Error(`删除失败（${res.status}）`)
      setGarments((prev) => prev.filter((item) => item.id !== g.id))
      notifyWardrobeUpdated()
      showToast('ok', `已删除「${g.name}」`)
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : '删除失败')
    }
  }

  const keyword = search.trim().toLowerCase()
  const filteredGarments = garments.filter((g) => {
    if (filter !== 'all' && g.maskType !== filter) return false
    if (!keyword) return true
    return (
      g.name.toLowerCase().includes(keyword) ||
      g.tags.some((t) => t.toLowerCase().includes(keyword)) ||
      g.discountLabel.toLowerCase().includes(keyword)
    )
  })

  const promoCount = garments.filter(
    (g) => g.discountLabel || (g.salePrice !== null && g.originalPrice !== null && g.salePrice < g.originalPrice),
  ).length

  return (
    <div className="merchant-app">
      <header className="m-topbar">
        <div className="m-brand-block">
          <h1 className="m-brand">MIRRORFIT</h1>
          <span className="m-badge">商户商品管理后台</span>
        </div>

        <div className="m-header-right">
          <div className="m-stats">
            <span>在售 {garments.length} 件</span>
            <span>促销 {promoCount} 件</span>
            <span className="sync-dot">自动同步客户端</span>
          </div>
          <a href="/" className="m-link-btn" target="_blank" rel="noreferrer">
            打开试衣镜客户端 ↗
          </a>
        </div>
      </header>

      {toast && (
        <div className={`m-toast ${toast.kind}`} role="status">
          {toast.text}
        </div>
      )}

      <div className="m-layout">
        {/* 左侧：上架新服装表单 */}
        <aside className="m-editor-panel">
          <div className="m-panel-head">
            <h2>上架新服装</h2>
            <p>添加的商品、标签与促销价格会自动同步到门店试衣镜</p>
          </div>

          <form className="m-form" onSubmit={(e) => void handleCreateSubmit(e)}>
            <label className={`m-upload-zone${uploadPreview ? ' has-preview' : ''}`}>
              {uploadPreview ? (
                <>
                  <img src={uploadPreview} alt="待上架预览" />
                  <span className="m-reupload-tip">点击更换图片</span>
                </>
              ) : (
                <div className="m-upload-placeholder">
                  <span className="m-upload-plus">＋</span>
                  <strong>点击选择服装图片</strong>
                  <small>支持 JPG / PNG / WebP，透明底自动铺白</small>
                </div>
              )}
              <input type="file" accept="image/*" onChange={handleSelectFile} />
            </label>

            <label className="m-field">
              <span>款式名称 *</span>
              <input
                type="text"
                placeholder="例如：复古三条杠运动夹克"
                maxLength={60}
                value={createForm.name}
                onChange={(e) => setCreateForm((p) => ({ ...p, name: e.target.value }))}
              />
            </label>

            <div className="m-field">
              <span>服装类型 *</span>
              <div className="m-pill-row">
                {MASK_OPTIONS.map((opt) => (
                  <button
                    type="button"
                    key={opt.value}
                    className={`m-pill${createForm.maskType === opt.value ? ' active' : ''}`}
                    onClick={() => setCreateForm((p) => ({ ...p, maskType: opt.value }))}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="m-field">
              <span>商品标签（可多选或自定义，最多 8 个）</span>
              <div className="m-pill-row">
                {PRESET_TAGS.map((tag) => (
                  <button
                    type="button"
                    key={tag}
                    className={`m-tag-chip${createForm.tags.includes(tag) ? ' selected' : ''}`}
                    onClick={() => toggleTag(setCreateForm, tag)}
                  >
                    {createForm.tags.includes(tag) ? '✓ ' : '+ '}
                    {tag}
                  </button>
                ))}
              </div>
              <div className="m-custom-tag-row">
                <input
                  type="text"
                  placeholder="输入自定义标签（如：纯棉、显瘦、春季新款）"
                  maxLength={20}
                  value={createForm.customTagInput}
                  onChange={(e) => setCreateForm((p) => ({ ...p, customTagInput: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      addCustomTag(setCreateForm)
                    }
                  }}
                />
                <button
                  type="button"
                  className="m-btn-outline"
                  onClick={() => addCustomTag(setCreateForm)}
                >
                  添加
                </button>
              </div>
              {createForm.tags.length > 0 && (
                <div className="m-selected-tags">
                  {createForm.tags.map((tag) => (
                    <span key={tag} className={`m-active-tag tone-${getTagTone(tag)}`}>
                      {tag}
                      <button
                        type="button"
                        aria-label={`移除 ${tag}`}
                        onClick={() => toggleTag(setCreateForm, tag)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="m-price-box">
              <div className="m-price-head">
                <span>价格与折扣设置</span>
                <div className="m-quick-disc">
                  {QUICK_DISCOUNTS.map((d) => (
                    <button
                      type="button"
                      key={d.label}
                      className="m-mini-chip"
                      onClick={() => applyQuickDiscount(setCreateForm, d.label, d.factor)}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="m-grid-2">
                <label className="m-field">
                  <span>原价（¥）</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="599"
                    value={createForm.originalPrice}
                    onChange={(e) => setCreateForm((p) => ({ ...p, originalPrice: e.target.value }))}
                  />
                </label>
                <label className="m-field">
                  <span>折后价 / 售价（¥）</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="479"
                    value={createForm.salePrice}
                    onChange={(e) => setCreateForm((p) => ({ ...p, salePrice: e.target.value }))}
                  />
                </label>
              </div>
              <div className="m-grid-2">
                <label className="m-field">
                  <span>折扣标签（自定义）</span>
                  <input
                    type="text"
                    maxLength={30}
                    placeholder="如：8折 / 立减¥100"
                    value={createForm.discountLabel}
                    onChange={(e) => setCreateForm((p) => ({ ...p, discountLabel: e.target.value }))}
                  />
                </label>
                <label className="m-field">
                  <span>折扣时间（自定义）</span>
                  <input
                    type="text"
                    maxLength={50}
                    placeholder="如：12.16 - 12.31 / 本周末限时"
                    value={createForm.discountPeriod}
                    onChange={(e) => setCreateForm((p) => ({ ...p, discountPeriod: e.target.value }))}
                  />
                </label>
              </div>
            </div>

            <button type="submit" className="m-btn-primary" disabled={submitting}>
              {submitting ? '正在上架并同步…' : '确认上架并同步到试衣镜'}
            </button>
          </form>
        </aside>

        {/* 右侧：在售商品管理列表 */}
        <main className="m-catalog-panel">
          <div className="m-catalog-toolbar">
            <div className="m-filter-row" role="tablist">
              {FILTER_OPTIONS.map((opt) => (
                <button
                  type="button"
                  key={opt.value}
                  className={`m-filter-tab${filter === opt.value ? ' active' : ''}`}
                  onClick={() => setFilter(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <input
              type="search"
              className="m-search"
              placeholder="搜索款式名称或标签…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {loading ? (
            <div className="m-empty">正在加载门店商品…</div>
          ) : filteredGarments.length === 0 ? (
            <div className="m-empty">
              {garments.length === 0
                ? '门店还没有上架商品，请在左侧上传第一件服装'
                : '没有符合条件的商品'}
            </div>
          ) : (
            <div className="m-product-grid">
              {filteredGarments.map((g) => {
                const displayPrice = g.salePrice ?? g.originalPrice
                const hasStrike =
                  g.salePrice !== null &&
                  g.originalPrice !== null &&
                  g.originalPrice > g.salePrice
                return (
                  <article key={g.id} className="m-product-card">
                    <div className="m-product-media">
                      <img src={g.image} alt={g.name} />
                      <span className="m-cat-badge">{MASK_SHORT_LABELS[g.maskType]}</span>
                      {g.discountLabel && (
                        <span className="m-disc-badge">{g.discountLabel}</span>
                      )}
                    </div>

                    <div className="m-product-body">
                      <h3 className="m-product-name" title={g.name}>
                        {g.name}
                      </h3>

                      {g.tags.length > 0 && (
                        <div className="m-product-tags">
                          {g.tags.map((tag) => (
                            <span key={tag} className={`m-tag-pill tone-${getTagTone(tag)}`}>
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="m-product-price-row">
                        {displayPrice !== null ? (
                          <>
                            <strong className="m-sale-price">{formatPrice(displayPrice)}</strong>
                            {hasStrike && (
                              <del className="m-orig-price">{formatPrice(g.originalPrice)}</del>
                            )}
                          </>
                        ) : (
                          <span className="m-no-price">未设置价格</span>
                        )}
                      </div>

                      {g.discountPeriod && (
                        <div className="m-period">活动时间：{g.discountPeriod}</div>
                      )}
                    </div>

                    <div className="m-product-actions">
                      <button
                        type="button"
                        className="m-card-btn"
                        onClick={() => openEditModal(g)}
                      >
                        编辑商品
                      </button>
                      <button
                        type="button"
                        className="m-card-btn danger"
                        onClick={() => void handleDelete(g)}
                      >
                        下架删除
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </main>
      </div>

      {/* 编辑商品弹窗 */}
      {editingId && (
        <div
          className="m-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="编辑商品"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingEdit) setEditingId(null)
          }}
        >
          <form className="m-modal-card" onSubmit={(e) => void handleSaveEdit(e)}>
            <div className="m-modal-head">
              <div className="m-modal-title-row">
                {editingImage && <img className="m-modal-thumb" src={editingImage} alt="" />}
                <div>
                  <h3>编辑商品信息</h3>
                  <p>保存后将自动同步至所有试衣镜客户端</p>
                </div>
              </div>
              <button
                type="button"
                className="m-close-btn"
                disabled={savingEdit}
                onClick={() => setEditingId(null)}
              >
                ×
              </button>
            </div>

            <div className="m-modal-scroll">
              <label className="m-field">
                <span>款式名称 *</span>
                <input
                  type="text"
                  maxLength={60}
                  value={editForm.name}
                  onChange={(e) => setEditForm((p) => ({ ...p, name: e.target.value }))}
                />
              </label>

              <div className="m-field">
                <span>服装类型 *</span>
                <div className="m-pill-row">
                  {MASK_OPTIONS.map((opt) => (
                    <button
                      type="button"
                      key={opt.value}
                      className={`m-pill${editForm.maskType === opt.value ? ' active' : ''}`}
                      onClick={() => setEditForm((p) => ({ ...p, maskType: opt.value }))}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="m-field">
                <span>商品标签</span>
                <div className="m-pill-row">
                  {PRESET_TAGS.map((tag) => (
                    <button
                      type="button"
                      key={tag}
                      className={`m-tag-chip${editForm.tags.includes(tag) ? ' selected' : ''}`}
                      onClick={() => toggleTag(setEditForm, tag)}
                    >
                      {editForm.tags.includes(tag) ? '✓ ' : '+ '}
                      {tag}
                    </button>
                  ))}
                </div>
                <div className="m-custom-tag-row">
                  <input
                    type="text"
                    placeholder="添加自定义标签"
                    maxLength={20}
                    value={editForm.customTagInput}
                    onChange={(e) => setEditForm((p) => ({ ...p, customTagInput: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addCustomTag(setEditForm)
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="m-btn-outline"
                    onClick={() => addCustomTag(setEditForm)}
                  >
                    添加
                  </button>
                </div>
                {editForm.tags.length > 0 && (
                  <div className="m-selected-tags">
                    {editForm.tags.map((tag) => (
                      <span key={tag} className={`m-active-tag tone-${getTagTone(tag)}`}>
                        {tag}
                        <button
                          type="button"
                          aria-label={`移除 ${tag}`}
                          onClick={() => toggleTag(setEditForm, tag)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="m-price-box">
                <div className="m-price-head">
                  <span>价格与折扣</span>
                  <div className="m-quick-disc">
                    {QUICK_DISCOUNTS.map((d) => (
                      <button
                        type="button"
                        key={d.label}
                        className="m-mini-chip"
                        onClick={() => applyQuickDiscount(setEditForm, d.label, d.factor)}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="m-grid-2">
                  <label className="m-field">
                    <span>原价（¥）</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="留空清空"
                      value={editForm.originalPrice}
                      onChange={(e) => setEditForm((p) => ({ ...p, originalPrice: e.target.value }))}
                    />
                  </label>
                  <label className="m-field">
                    <span>折后价 / 售价（¥）</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="留空清空"
                      value={editForm.salePrice}
                      onChange={(e) => setEditForm((p) => ({ ...p, salePrice: e.target.value }))}
                    />
                  </label>
                </div>
                <div className="m-grid-2">
                  <label className="m-field">
                    <span>折扣标签</span>
                    <input
                      type="text"
                      maxLength={30}
                      placeholder="如：8折 / 立减¥100"
                      value={editForm.discountLabel}
                      onChange={(e) => setEditForm((p) => ({ ...p, discountLabel: e.target.value }))}
                    />
                  </label>
                  <label className="m-field">
                    <span>折扣时间</span>
                    <input
                      type="text"
                      maxLength={50}
                      placeholder="如：12.16 - 12.31"
                      value={editForm.discountPeriod}
                      onChange={(e) => setEditForm((p) => ({ ...p, discountPeriod: e.target.value }))}
                    />
                  </label>
                </div>
              </div>
            </div>

            <div className="m-modal-footer">
              <button
                type="button"
                className="m-btn-outline"
                disabled={savingEdit}
                onClick={() => setEditingId(null)}
              >
                取消
              </button>
              <button type="submit" className="m-btn-primary m-btn-save" disabled={savingEdit}>
                {savingEdit ? '保存中…' : '保存并同步'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}

export default MerchantApp
