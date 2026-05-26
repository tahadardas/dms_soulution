# Product Image Flow

## Architecture

Products store a single `image_url TEXT` column in the `products` table. Images are served from the filesystem, not stored in the database.

```
apps/uploads/products/{filename}   ← files on disk
         ↑ POST/DELETE
apps/api (Fastify multipart + static)
         ↑ HTTP
apps/web (ImageUploader, ProductsPage, OrderPad)
```

## Database

- **Migration**: `apps/api/src/db/migrations/0030_add_product_images.ts`
- Uses `ensureColumn('products', 'image_url', 'TEXT')` — idempotent, safe to re-run
- Run: `cd apps/api && npm run db:verify`

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/inventory/products/:id/image` | Upload/replace product image |
| `DELETE` | `/inventory/products/:id/image` | Remove product image |

### Upload

- Accepts `multipart/form-data` with field name `image`
- Validates as image (JPEG, PNG, WebP, GIF, AVIF)
- Max 5MB (`@fastify/multipart` limit)
- File saved to `uploads/products/{id}-{timestamp}.{ext}`
- Updates `products.image_url` in DB
- Old file deleted automatically on replace

### Delete

- Removes file from disk
- Sets `products.image_url` to `NULL`

## Static Serving

`@fastify/static` serves `apps/uploads/` at the `/uploads/` prefix:

```
http://localhost:3000/uploads/products/{filename}
```

## Frontend

### ImageUploader Component (`packages/ui/src/components/ImageUploader.tsx`)

- Drag-and-drop zone
- On-hover overlay (Replace / Remove)
- Shows placeholder SVG when no image
- Used in `ProductFormPage`

### ProductsPage Thumbnail

- `<img>` tag with `?w=64` query param for smaller fetch
- SVG fallback with product icon when no image

### POS OrderPad Product Tiles

- `<img>` with `loading="lazy"`, `onError` fallback to placeholder
- 90px fixed-height image container with `object-fit: cover`
- Placeholder SVG when no image or on load error

## Key Config

- Vite proxy at `apps/web/vite.config.ts` forwards `/uploads/*` to API
- Desktop/Electron uses full API URL `http://localhost:3000/uploads/...`
- Upload dir: `apps/uploads/products/` (gitignored except `.gitkeep`)
