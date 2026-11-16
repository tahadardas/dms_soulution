export type ReorderableProduct = { id: number };

/** Returns a new list with the source item placed immediately before the target. */
export const moveProductBefore = <T extends ReorderableProduct>(
    products: readonly T[],
    sourceProductId: number,
    targetProductId: number
): T[] => {
    if (sourceProductId === targetProductId) return [...products];

    const sourceIndex = products.findIndex(product => product.id === sourceProductId);
    const targetIndex = products.findIndex(product => product.id === targetProductId);
    if (sourceIndex < 0 || targetIndex < 0) return [...products];

    const reordered = [...products];
    const [movedProduct] = reordered.splice(sourceIndex, 1);
    const insertionIndex = reordered.findIndex(product => product.id === targetProductId);
    if (!movedProduct || insertionIndex < 0) return [...products];

    reordered.splice(insertionIndex, 0, movedProduct);
    return reordered;
};
