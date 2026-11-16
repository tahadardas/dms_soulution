import React, { useCallback, useEffect, useState } from 'react';
import { useForm, SubmitHandler } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { 
    Button, Card, CardContent, CardHeader, CardTitle, Input, Select, Switch,
    useToast, StandardPage, LoadingState, FormField,
    ImageUploader
} from '@dms/ui';
import { useNavigate } from 'react-router-dom';
import CategoryManager from '../components/products/CategoryManager';
import RecipeEditor from '../components/products/RecipeEditor';
import ProductNotePresetsEditor from '../components/products/ProductNotePresetsEditor';
import UnitManager from '../components/products/UnitManager';
import PermissionGate from '../components/PermissionGate';
import { useApi } from '../hooks/useApi';
import { useCan } from '../hooks/useCan';
import { PERMISSIONS } from '../lib/permissions';
import { Category, Product, ProductNotePreset, RecipeLine, Unit } from '../types/products';
import { ProductFormSchema, ProductFormValues } from '@dms/shared';
import { useTranslation } from 'react-i18next';
import '../styles/ProductFormPage.css';
import { useAppConfig } from '../context/AppConfigContext';
import { buildAssetUrl } from '../lib/api';
import { Image as ImageIcon, Info, Plus, Save } from 'lucide-react';

export interface ProductFormPageProps {
    mode: 'create' | 'edit';
    productId?: string;
}

export const ProductFormPage: React.FC<ProductFormPageProps> = ({ mode, productId }) => {
    const api = useApi();
    const { apiUrl } = useAppConfig();
    const toast = useToast();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const canEdit = useCan(PERMISSIONS.PRD_EDIT);
    const canCreate = useCan(PERMISSIONS.PRD_CREATE);
    const isEdit = mode === 'edit';
    const isReadOnly = isEdit ? !canEdit : !canCreate;

    const [categories, setCategories] = useState<Category[]>([]);
    const [units, setUnits] = useState<Unit[]>([]);
    const [ingredients, setIngredients] = useState<Product[]>([]);
    const [recipeLines, setRecipeLines] = useState<RecipeLine[]>([]);
    const [notePresets, setNotePresets] = useState<ProductNotePreset[]>([]);
    const [isLoading, setIsLoading] = useState(isEdit);
    const [isRefLoading, setIsRefLoading] = useState(true);
    const [isCategoryOpen, setIsCategoryOpen] = useState(false);
    const [isUnitOpen, setIsUnitOpen] = useState(false);
    const [imageUrl, setImageUrl] = useState<string | null>(null);
    const [uploading, setUploading] = useState(false);
    const [loadError, setLoadError] = useState('');

    const {
        register, handleSubmit, setValue, watch, reset,
        formState: { errors, isSubmitting }
    } = useForm<ProductFormValues>({
        resolver: zodResolver(ProductFormSchema) as any,
        defaultValues: {
            name: '',
            sku: '',
            type: 'FINISHED_GOOD',
            price: 0,
            is_active: true
        }
    });

    const productType = watch('type');

    const loadReferences = useCallback(async () => {
        setIsRefLoading(true);
        setLoadError('');
        try {
            const [categoriesData, unitsData, ingredientData] = await Promise.all([
                api<{ items: Category[] }>('/inventory/categories'),
                api<{ items: Unit[] }>('/inventory/units'),
                api<{ items: Product[] }>('/inventory/products?isActive=true&pageSize=500&type=RAW_MATERIAL')
            ]);
            setCategories(categoriesData.items || []);
            setUnits(unitsData.items || []);
            setIngredients(ingredientData.items || []);
        } catch (error: any) {
            setLoadError(error?.message || t('errors.products.referencesLoadFailed'));
        } finally {
            setIsRefLoading(false);
        }
    }, [api, t]);

    useEffect(() => {
        const loadProduct = async () => {
            if (!isEdit || !productId) return;
            setIsLoading(true);
            try {
                const productData = await api<Product>(`/inventory/products/${productId}`);
                reset({
                    name: productData.name,
                    sku: productData.sku,
                    type: productData.type as any,
                    price: productData.price,
                    description: productData.description,
                    min_stock_level: productData.min_stock_level,
                    category_id: productData.category_id,
                    unit_id: productData.unit_id,
                    is_active: productData.is_active === 1
                });
                setImageUrl((productData as any).image_url || null);
                const [recipeData, presetsData] = await Promise.all([
                    api<RecipeLine[]>(`/inventory/products/${productId}/recipe`),
                    api<ProductNotePreset[]>(`/inventory/products/${productId}/note-presets`).catch(() => [] as ProductNotePreset[])
                ]);
                setRecipeLines(recipeData || []);
                setNotePresets((presetsData as unknown as ProductNotePreset[]) || []);
            } catch (error: any) {
                setLoadError(error?.message || t('errors.products.loadFailed'));
            } finally {
                setIsLoading(false);
            }
        };

        loadReferences();
        loadProduct();
    }, [api, isEdit, productId, reset, loadReferences, t]);

    const handleImageUpload = async (file: File) => {
        if (!productId && !isEdit) {
            toast.error(t('products.form.errors.saveFirst', 'Please save the product first'));
            return;
        }
        setUploading(true);
        try {
            const formData = new FormData();
            formData.append('file', file);
            const res = await api<any>(`/inventory/products/${productId}/image`, {
                method: imageUrl ? 'PUT' : 'POST',
                body: formData,
                headers: {}
            });
            setImageUrl(res.image_url);
            toast.success(t('toast.products.imageUploaded', 'Image uploaded'));
        } catch (err: any) {
            toast.error(err.message || t('errors.products.imageUploadFailed', 'Failed to upload image'));
        } finally {
            setUploading(false);
        }
    };

    const handleImageRemove = async () => {
        if (!productId) return;
        setUploading(true);
        try {
            await api(`/inventory/products/${productId}/image`, { method: 'DELETE' });
            setImageUrl(null);
            toast.success(t('toast.products.imageRemoved', 'Image removed'));
        } catch (err: any) {
            toast.error(err.message || t('errors.products.imageRemoveFailed', 'Failed to remove image'));
        } finally {
            setUploading(false);
        }
    };

    const onSubmit: SubmitHandler<ProductFormValues> = async (data) => {
        try {
            const method = isEdit ? 'PUT' : 'POST';
            const url = isEdit ? `/inventory/products/${productId}` : '/inventory/products';
            const res = await api<Product>(url, {
                method,
                body: JSON.stringify({
                    name: data.name.trim(),
                    type: data.type,
                    price: data.price,
                    description: data.description?.trim() || null,
                    min_stock_level: data.min_stock_level ?? null,
                    category_id: data.category_id ?? null,
                    unit_id: data.unit_id ?? null,
                    is_active: data.is_active ? 1 : 0
                })
            });

            if (data.type === 'FINISHED_GOOD') {
                try {
                    const hasInvalidRecipe = recipeLines.some(
                        (line) => !line.ingredient_id || Number(line.ingredient_id) <= 0 || !Number.isFinite(Number(line.quantity)) || Number(line.quantity) <= 0
                    );
                    if (hasInvalidRecipe) {
                        toast.error(t('errors.products.recipeInvalid', 'Please select a valid ingredient and quantity for all recipe lines'));
                        if (!isEdit) navigate(`/products/${res.id}`);
                        return;
                    }
                    const sanitizedRecipe = recipeLines.map((line) => ({
                        ingredient_id: Number(line.ingredient_id),
                        quantity: Number(line.quantity),
                        unit_id: line.unit_id ? Number(line.unit_id) : null,
                        waste_percent: line.waste_percent ?? null,
                        notes: line.notes ?? null
                    }));
                    await api(`/inventory/products/${isEdit ? productId : res.id}/recipe`, {
                        method: 'PUT',
                        body: JSON.stringify({ items: sanitizedRecipe })
                    });
                } catch (recipeError: any) {
                    toast.error(recipeError?.message || t('errors.products.recipeSaveFailed'));
                    if (!isEdit) navigate(`/products/${res.id}`);
                    return;
                }
            }

            // Save note presets (for all product types; presets are optional)
            if (notePresets.length > 0 || isEdit) {
                try {
                    const sanitizedPresets = notePresets
                        .map((p) => ({ label: String(p.label || '').trim() }))
                        .filter((p) => p.label.length > 0);
                    // Deduplicate case-insensitive, keep first occurrence
                    const seen = new Set<string>();
                    const deduped: { label: string }[] = [];
                    for (const p of sanitizedPresets) {
                        const key = p.label.toLowerCase();
                        if (seen.has(key)) continue;
                        seen.add(key);
                        deduped.push(p);
                    }
                    if (deduped.length > 0) {
                        await api(`/inventory/products/${isEdit ? productId : res.id}/note-presets`, {
                            method: 'PUT',
                            body: JSON.stringify({ items: deduped })
                        });
                    } else if (isEdit) {
                        // Clear presets if all removed
                        await api(`/inventory/products/${productId}/note-presets`, {
                            method: 'PUT',
                            body: JSON.stringify({ items: [] })
                        });
                    }
                } catch (presetError: any) {
                    toast.error(presetError?.message || t('errors.products.notePresetsSaveFailed', 'فشل حفظ ملاحظات المنتج'));
                    if (!isEdit) navigate(`/products/${res.id}`);
                    return;
                }
            }

            toast.success(isEdit ? t('toast.products.updated') : t('toast.products.created'));
            if (!isEdit) navigate(`/products/${res.id}`);
        } catch (err: any) {
            toast.error(err.message || t('errors.products.saveFailed'));
        }
    };

    if (isLoading || isRefLoading) return <LoadingState />;

    return (
        <StandardPage
            className="product-form-shell"
            title={isEdit ? t('products.form.titleEdit') : t('products.form.titleNew')}
            subtitle={isEdit ? t('products.form.subtitleEdit') : t('products.form.subtitleNew')}
            actions={
                <div className="product-form-page__actions">
                    <Button type="button" variant="ghost" onClick={() => navigate('/products')}>
                        {t('common.cancel')}
                    </Button>
                    <PermissionGate perm={isEdit ? PERMISSIONS.PRD_EDIT : PERMISSIONS.PRD_CREATE}>
                        <Button type="submit" form="product-form" isLoading={isSubmitting}>
                            <Save size={17} aria-hidden="true" />
                            {isEdit ? t('common.saveChanges') : t('products.form.actions.create')}
                        </Button>
                    </PermissionGate>
                </div>
            }
        >
            {loadError && <div className="product-form-page__error" role="alert">{loadError}</div>}
            {isReadOnly && <div className="product-form-page__notice">{t('products.form.readOnlyNotice')}</div>}

            <form id="product-form" className="product-form-page" onSubmit={handleSubmit(onSubmit as any)} noValidate>
                <div className="product-form-layout">
                    <div className="product-form-main">
                        <Card>
                            <CardHeader className="product-form-section-header">
                                <div>
                                    <CardTitle>{t('products.form.sections.basics')}</CardTitle>
                                    <p>{t('products.form.sections.basicsSubtitle')}</p>
                                </div>
                            </CardHeader>
                            <CardContent className="product-form-grid">
                            <FormField label={t('products.form.fields.name')} error={errors.name?.message} required>
                                <Input {...register('name')} autoFocus={!isEdit} disabled={isReadOnly} placeholder={t('products.form.placeholders.name')} />
                            </FormField>
                            <FormField label={t('products.form.fields.skuAuto')}>
                                <Input
                                    value={isEdit ? (watch('sku') || '') : t('products.form.skuGeneratedValue')}
                                    readOnly
                                    dir="ltr"
                                    className="product-form-sku-input"
                                    hint={t('products.form.skuGeneratedHint')}
                                />
                            </FormField>
                            <FormField label={t('products.form.fields.type')} error={errors.type?.message} required>
                                <Select {...register('type')} disabled={isReadOnly}>
                                    <option value="FINISHED_GOOD">{t('products.form.types.finishedGood')}</option>
                                    <option value="RAW_MATERIAL">{t('products.form.types.rawMaterial')}</option>
                                    <option value="SERVICE">{t('products.form.types.service')}</option>
                                </Select>
                            </FormField>
                            <FormField label={t('products.form.fields.category')}>
                                <div className="product-form-inline-control">
                                    <Select
                                        {...register('category_id', {
                                            setValueAs: value => value === '' ? null : Number(value)
                                        })}
                                        disabled={isReadOnly}
                                    >
                                        <option value="">{t('products.form.uncategorized')}</option>
                                        {categories.map(category => (
                                            <option key={category.id} value={category.id}>
                                                {category.name}{category.is_active === 0 ? ` (${t('common.inactive')})` : ''}
                                            </option>
                                        ))}
                                    </Select>
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        aria-label={t('products.actions.manageCategories')}
                                        disabled={isReadOnly}
                                        onClick={() => setIsCategoryOpen(true)}
                                    >
                                        <Plus size={17} aria-hidden="true" />
                                    </Button>
                                </div>
                            </FormField>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader className="product-form-section-header">
                                <div>
                                    <CardTitle>{t('products.form.sections.inventoryPricing')}</CardTitle>
                                    <p>{t('products.form.sections.inventoryPricingSubtitle')}</p>
                                </div>
                            </CardHeader>
                            <CardContent className="product-form-grid">
                            <FormField label={t('products.form.fields.price')} error={errors.price?.message}>
                                <Input type="number" min="0" step="0.01" inputMode="decimal" disabled={isReadOnly} {...register('price', { valueAsNumber: true })} />
                            </FormField>
                            <FormField label={t('products.form.fields.unit')}>
                                <div className="product-form-inline-control">
                                    <Select
                                        {...register('unit_id', {
                                            setValueAs: value => value === '' ? null : Number(value)
                                        })}
                                        disabled={isReadOnly}
                                    >
                                        <option value="">{t('products.form.selectUnit')}</option>
                                        {units.map(unit => (
                                            <option key={unit.id} value={unit.id}>
                                                {unit.name}{unit.abbreviation ? ` (${unit.abbreviation})` : ''}
                                            </option>
                                        ))}
                                    </Select>
                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        aria-label={t('products.actions.manageUnits')}
                                        disabled={isReadOnly}
                                        onClick={() => setIsUnitOpen(true)}
                                    >
                                        <Plus size={17} aria-hidden="true" />
                                    </Button>
                                </div>
                            </FormField>
                            {productType !== 'SERVICE' && (
                                <FormField label={t('products.form.fields.minStock')} error={errors.min_stock_level?.message}>
                                    <Input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        inputMode="decimal"
                                        disabled={isReadOnly}
                                        placeholder="0"
                                        {...register('min_stock_level', {
                                            setValueAs: value => value === '' ? null : Number(value)
                                        })}
                                    />
                                </FormField>
                            )}
                            </CardContent>
                        </Card>

                        {productType === 'FINISHED_GOOD' && (
                            <Card>
                                <CardHeader className="product-form-section-header">
                                    <div>
                                        <CardTitle>{t('products.form.sections.recipe')}</CardTitle>
                                        <p>{t('products.form.recipeHint')}</p>
                                    </div>
                                </CardHeader>
                                <CardContent>
                                    <RecipeEditor
                                        lines={recipeLines}
                                        ingredients={ingredients}
                                        units={units}
                                        onChange={setRecipeLines}
                                        disabled={isReadOnly}
                                    />
                                </CardContent>
                            </Card>
                        )}

                        <Card>
                            <CardHeader className="product-form-section-header">
                                <div>
                                    <CardTitle>{t('products.form.sections.notePresets', 'ملاحظات المنتج السريعة')}</CardTitle>
                                    <p>{t('products.form.sections.notePresetsSubtitle', 'أضف خيارات سريعة مثل: بدون دبس، بدون حد، مع دبس... ستظهر كأزرار في نقطة البيع عند إضافة ملاحظة لهذا المنتج.')}</p>
                                </div>
                            </CardHeader>
                            <CardContent>
                                <ProductNotePresetsEditor
                                    presets={notePresets as any}
                                    onChange={setNotePresets as any}
                                    disabled={isReadOnly}
                                />
                            </CardContent>
                        </Card>
                    </div>

                    <aside className="product-form-sidebar">
                        <Card>
                            <CardHeader>
                                <CardTitle>{t('common.status')}</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <div className="product-form-status">
                                    <div>
                                        <strong>{watch('is_active') ? t('common.active') : t('common.inactive')}</strong>
                                        <span>{t('products.form.statusHint')}</span>
                                    </div>
                                    <Switch
                                        label={t('common.status')}
                                        checked={watch('is_active')}
                                        disabled={isReadOnly}
                                        onCheckedChange={(value) => setValue('is_active', value)}
                                    />
                                </div>
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader>
                                <CardTitle>{t('products.form.fields.image')}</CardTitle>
                            </CardHeader>
                            <CardContent>
                                {isEdit ? (
                                    <ImageUploader
                                        currentImage={buildAssetUrl(apiUrl, imageUrl)}
                                        onUpload={handleImageUpload}
                                        onRemove={handleImageRemove}
                                        uploading={uploading}
                                        disabled={isReadOnly}
                                        labels={{
                                            previewAlt: t('products.form.image.previewAlt'),
                                            replace: t('products.form.image.replace'),
                                            remove: t('products.form.image.remove'),
                                            dropzone: t('products.form.image.dropzone'),
                                            hint: t('products.form.image.hint'),
                                            uploading: t('products.form.image.uploading'),
                                            invalidType: t('products.form.image.invalidType'),
                                            fileTooLarge: t('products.form.image.fileTooLarge', { maxSizeMB: 2 })
                                        }}
                                    />
                                ) : (
                                    <div className="product-form-image-pending">
                                        <ImageIcon size={28} aria-hidden="true" />
                                        <span>{t('products.form.image.saveFirstHint')}</span>
                                    </div>
                                )}
                            </CardContent>
                        </Card>

                        <Card>
                            <CardHeader>
                                <CardTitle>{t('products.form.fields.description')}</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <Input
                                    {...register('description')}
                                    multiline
                                    rows={6}
                                    disabled={isReadOnly}
                                    className="product-form-description"
                                    placeholder={t('products.form.placeholders.description')}
                                />
                            </CardContent>
                        </Card>

                        <div className="product-form-tip">
                            <Info size={18} aria-hidden="true" />
                            <span>{t('products.form.posVisibilityHint')}</span>
                        </div>
                    </aside>
                </div>
            </form>

            <CategoryManager isOpen={isCategoryOpen} onClose={() => setIsCategoryOpen(false)} onUpdated={loadReferences} />
            <UnitManager isOpen={isUnitOpen} onClose={() => setIsUnitOpen(false)} onUpdated={loadReferences} />
        </StandardPage>
    );
};

export default ProductFormPage;
