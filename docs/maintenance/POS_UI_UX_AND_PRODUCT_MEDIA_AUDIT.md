# POS UI/UX & Product Media Audit

## 1. Why Discount Disappeared from POS

**Root cause:** The discount was **not removed from code** — it still exists in `CartPanel.tsx` (lines 180-218 for input, 266-293 for summary display). However:

- The discount input section is wrapped in `posSettings.allowDiscounts` which loads from `GET /settings/pos`. If the API does **not** return an `allowDiscounts` field, the entire section is hidden.
- Even when visible, the discount input is **visually buried** inside a crowded `<div>` at the bottom of the cart body (`padding: 12px 16px`) alongside notes, table, service charge, and tips fields — users must scroll past many fields to find it.
- The discount **summary lines** (subtotal, discount amount) in the footer only render when `actualDiscount > 0`, so users don't see the discount section unless they've already entered a value.
- **No visual separation** between pricing options and other order fields.

**Fix required:**
1. Ensure `allowDiscounts` field is returned by `/settings/pos` or default to `true`.
2. Restructure CartPanel with clear visual sections (collapsible/accordion).
3. Move discount input into the **footer pricing section** where totals are displayed, not buried in the middle of the body.
4. Show subtotal, discount, service, tips, and total in a unified pricing summary.

## 2. Why Product Description Disappeared from POS

**Root cause:** The backend (`pos.service.ts`) uses `SELECT p.*` which **does** return `description`. However, the **OrderPad product tile template** was rewritten in the POS UI refactor and **removed the description display**.

**Old tile (had description):**
```
<div className="pos-product-tile__content">
  <span class="pos-product-name">{highlightMatch(product.name, debouncedSearch)}</span>
  {product.description && (
    <span class="pos-product-description">
      {highlightMatch(product.description, debouncedSearch)}
    </span>
  )}
  ...
</div>
```

**New tile (missing description):**
```
<div className="pos-product-tile__image">...</div>
<span className="pos-product-tile__name">...</span>
<span className="pos-product-tile__price">...</span>
```

**Fix required:** Add description back to the product tile with proper truncation (max 2 lines, ellipsis).

## 3. What's Missing for Product Image Support

### Database
- **No column** exists on the `products` table for images (`image_url`, `image_path`, `thumbnail_path`, or any media reference).

### Backend (API)
- **No file upload plugin** registered (`@fastify/multipart` not installed or configured).
- **No static file serving** configured (`@fastify/static` not installed).
- **No upload endpoint** (`POST /products/:id/image` or similar).
- **No product-media association table** or relationship.

### Frontend
- `ProductsPage.tsx`: No image column in the table.
- `ProductFormPage.tsx`: No image uploader, no image preview.
- `OrderPad.tsx`: No image display in product tiles, no fallback/placeholder.

### Full-stack checklist needed:
1. Add `image_url TEXT` column to `products` table via migration.
2. Register `@fastify/multipart` and `@fastify/static` plugins in API.
3. Create upload directory (e.g., `uploads/products/`).
4. Add CRUD endpoints for product images.
5. Add image uploader component to `ProductFormPage`.
6. Add thumbnail column to `ProductsPage` table.
7. Add image display with fallback to `OrderPad` product tiles.

## 4. Pages That Need UI/UX Unification

### Pages using direct `PageHeader` (no `StandardPage` wrapper):
| Page | Status | Issues |
|------|--------|--------|
| `ProductsPage.tsx` | Uses PageHeader + Card + Table | No image column, basic filter layout |
| `DashboardPage.tsx` | Custom hero + grid | Doesn't use StandardPage, unique styling |
| `CustomersPage.tsx` (if exists) | Unknown | Likely same pattern as Products |
| `SalesInvoicesPage.tsx` | Unknown | Likely same pattern |
| `InventoryPage.tsx` | Unknown | Likely same pattern |

### Pages using `StandardPage`:
| Page | Status |
|------|--------|
| `ProductFormPage.tsx` | Uses `@dms/ui` StandardPage |
| `CustomerFormPage.tsx` (if exists) | Assumed same pattern |

### POS-specific pages (refactored but need improvement):
| Component | Status |
|-----------|--------|
| `CartPanel.tsx` | Overhaul needed - clear sections, pricing visibility |
| `OrderPad.tsx` | Needs description + images back |
| `POSTopBar.tsx` | Good |
| `POSQuickActions.tsx` | Good |
| `POSStatusBar.tsx` | Good |

## 5. Files to Be Modified

### Database
| File | Change |
|------|--------|
| `apps/api/src/db/migrations/0028_add_product_images.ts` | New: Add `image_url` column to `products` |

### Backend API
| File | Change |
|------|--------|
| `apps/api/src/index.ts` | Register `@fastify/multipart` and `@fastify/static` |
| `apps/api/src/routes/inventory.routes.ts` | Add image upload/delete endpoints |
| `apps/api/src/services/inventoryService.ts` | Add image CRUD methods |
| `apps/api/src/services/pos.service.ts` | Ensure `image_url` is returned |
| `apps/api/package.json` | Add `@fastify/multipart`, `@fastify/static` |

### Frontend Shared
| File | Change |
|------|--------|
| `packages/ui/src/index.ts` | Export new ImageUploader component |
| `packages/ui/src/components/ImageUploader.tsx` | New: Drag-and-drop upload with preview |

### Frontend Web
| File | Change |
|------|--------|
| `apps/web/src/pages/POSPage.tsx` | Minor layout fixes |
| `apps/web/src/pages/pos-components/CartPanel.tsx` | Restructure with clear sections, move discount to footer |
| `apps/web/src/pages/pos-components/OrderPad.tsx` | Add description + image to product tiles |
| `apps/web/src/pages/ProductsPage.tsx` | Add image thumbnail column |
| `apps/web/src/pages/ProductFormPage.tsx` | Add image uploader |
| `apps/web/src/pages/DashboardPage.tsx` | Unify with StandardPage pattern |
| `apps/web/src/styles/pos/products.css` | Add description styles to tiles |
| `apps/web/src/styles/pos/cart.css` | Add discount section styles |
| `apps/web/src/i18n/locales/ar/common.json` | Fix translation keys |
| `apps/web/src/i18n/locales/en/common.json` | Fix translation keys |

## 6. Potential Risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| `@fastify/multipart` version conflict | Build failure | Pin to compatible version |
| File upload directory not writable | Image upload fails | Create directory with proper permissions |
| Image URLs in POS not accessible from Electron/Desktop | Broken images | Use relative paths + static serving |
| Migration conflicts on existing databases | Schema mismatch | Use idempotent `ensureColumn` helper |
| Large images slow down POS product grid | Performance | Generate thumbnails, lazy loading |
| RTL text overrides for image uploader | Layout broken | Test RTL with image uploader |
| Discount `allowDiscounts` missing from settings API | Discount hidden | Default to `true` if API field missing |
| OrderTypeSelector doubling up in CartPanel | Cluttered UI | Remove duplicate, keep unified layout |

## 7. Required Tests After Modifications

### Build & Type Check
- [ ] `npm run typecheck --workspaces --if-present`
- [ ] `npm run build --workspace=@dms/shared`
- [ ] `npm run build --workspace=@dms/web`
- [ ] `npm run build --workspace=@dms/api`

### POS Flows
- [ ] Open POS session
- [ ] Browse products - description visible
- [ ] Browse products - image visible (or placeholder)
- [ ] Add product to cart
- [ ] Adjust quantity (+/-)
- [ ] Remove product
- [ ] Apply fixed discount - affects total
- [ ] Apply percentage discount - affects total
- [ ] Add service charge
- [ ] Add tips
- [ ] Verify subtotal/discount/service/tips/total all display correctly
- [ ] Payment method: Cash
- [ ] Payment method: Card
- [ ] Payment method: Transfer
- [ ] Payment method: Credit (requires customer)
- [ ] Order type: Dine-in (table selector shows)
- [ ] Order type: Takeaway (no extra fields)
- [ ] Order type: Delivery (delivery panel shows)
- [ ] Submit order (F8)
- [ ] Print last order (F9)
- [ ] Send kitchen (F10)
- [ ] Process return
- [ ] Cash in/out
- [ ] Close session

### Product Image Flows
- [ ] Open product form (new) - image uploader shows placeholder
- [ ] Upload image
- [ ] Image preview shows
- [ ] Replace image
- [ ] Remove image
- [ ] Open product form (edit) - existing image loads
- [ ] Product list shows thumbnail
- [ ] POS shows product image (or placeholder)
- [ ] Large images don't break layout
- [ ] Broken image URL shows fallback

### Translation / i18n
- [ ] No raw translation keys visible in POS
- [ ] Arabic UI reads naturally
- [ ] English UI reads naturally
- [ ] RTL layout correct for image uploader

### Responsive / Device
- [ ] 1024×768: usable
- [ ] 1366×768: usable
- [ ] 1920×1080: optimal
