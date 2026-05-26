# UI/UX Design Standards

## Page Patterns

### Admin Pages

Standard pages use the `StandardPage` component (`packages/ui/src/components/StandardPage.tsx`):

- **PageHeader**: Title, subtitle, breadcrumbs
- **Action bar**: Primary action buttons (New, Export, etc.)
- **DataTable**: Search, filter, paginated table
- **Empty state**: SVG icon + title + description

### POS Pages

POS has its own layout (not `StandardPage`):

- **POSPage.tsx**: Full-screen flex layout (no app chrome)
- **Left panel**: OrderPad (product grid + search + categories)
- **Right panel**: CartPanel (cart + order info)
- **Top bar**: Branch, session, settings, close
- **Bottom bar**: Quick actions (F8/F9/F10)

## KPI Card Pattern

Used by DashboardPage, defined inline:

```
┌──────────────────────────────┐
│ [icon]          [status badge] │
│ Label                         │
│ Value (large)                 │
│ ▸ trend hint                  │
├──────────────────────────────┤
│ Action link          ▸        │
└──────────────────────────────┘
```

- Icon box color changes by variant (success/info/warning/danger)
- Card lifts on hover with primary border

## Modal Pattern

Uses `@dms/ui` Modal component:

- `isOpen`/`onClose` props
- `title` string prop
- Children for body content
- Footer with action buttons

## Form Conventions

- Sidebar panels for supplementary info (e.g., image uploader)
- Consistent field labels via i18n keys
- Save/Cancel buttons at bottom
- Validation errors inline below fields

## Image Handling

- `ImageUploader` component for product images
- Fallback placeholder SVGs in lists and POS tiles
- Lazy loading (`loading="lazy"`) in grid views
- Error handling via `onError` callback on `<img>`

## Responsive Breakpoints

- 1024×768: minimum supported
- 1366×768: common POS
- 1920×1080: full HD

POS layout uses `grid-template-columns: 1fr 380px` with 380px CartPanel.

## RTL Support

- All layout uses logical properties (`margin-inline-start`, `padding-inline-end`, `border-inline-start`)
- Badges positioned with `inset-inline-*` for mirroring
- `dir="auto"` on text inputs
- Arabic translations in `ar/common.json`

## Color Tokens

POS uses its own CSS custom properties (`--pos-*`) to avoid conflicts with admin theme. Admin uses standard `--color-*`, `--bg-*`, `--text-*`, `--border-*` tokens.
