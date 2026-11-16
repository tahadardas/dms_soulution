import React, { useRef, useState } from 'react';

interface ImageUploaderProps {
    currentImage?: string | null;
    onUpload: (file: File) => void;
    onRemove: () => void;
    uploading?: boolean;
    accept?: string;
    maxSizeMB?: number;
    disabled?: boolean;
    labels?: Partial<{
        previewAlt: string;
        replace: string;
        remove: string;
        dropzone: string;
        hint: string;
        uploading: string;
        invalidType: string;
        fileTooLarge: string;
    }>;
}

export const ImageUploader: React.FC<ImageUploaderProps> = ({
    currentImage,
    onUpload,
    onRemove,
    uploading = false,
    accept = 'image/jpeg,image/png,image/webp',
    maxSizeMB = 2,
    disabled = false,
    labels = {}
}) => {
    const inputRef = useRef<HTMLInputElement>(null);
    const [dragOver, setDragOver] = useState(false);
    const [error, setError] = useState('');
    const copy = {
        previewAlt: labels.previewAlt || 'Product image',
        replace: labels.replace || 'Replace',
        remove: labels.remove || 'Remove',
        dropzone: labels.dropzone || 'Click or drag image here',
        hint: labels.hint || `JPG, PNG, WebP up to ${maxSizeMB}MB`,
        uploading: labels.uploading || 'Uploading...',
        invalidType: labels.invalidType || 'Please select an image file',
        fileTooLarge: labels.fileTooLarge || `File too large (max ${maxSizeMB}MB)`
    };

    const handleFile = (file: File) => {
        if (disabled) return;
        setError('');
        if (!file.type.startsWith('image/')) {
            setError(copy.invalidType);
            return;
        }
        if (file.size > maxSizeMB * 1024 * 1024) {
            setError(copy.fileTooLarge);
            return;
        }
        onUpload(file);
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setDragOver(false);
        if (disabled) return;
        const file = e.dataTransfer.files[0];
        if (file) handleFile(file);
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) handleFile(file);
    };

    return (
        <div className={`dms-image-uploader ${disabled ? 'dms-image-uploader--disabled' : ''}`}>
            {currentImage ? (
                <div className="dms-image-uploader__preview">
                    <img src={currentImage} alt={copy.previewAlt} />
                    {!disabled && <div className="dms-image-uploader__overlay">
                        <button
                            type="button"
                            className="dms-image-uploader__btn"
                            onClick={() => inputRef.current?.click()}
                            disabled={uploading || disabled}
                        >
                            {copy.replace}
                        </button>
                        <button
                            type="button"
                            className="dms-image-uploader__btn dms-image-uploader__btn--danger"
                            onClick={onRemove}
                            disabled={uploading || disabled}
                        >
                            {copy.remove}
                        </button>
                    </div>}
                </div>
            ) : (
                <div
                    className={`dms-image-uploader__dropzone ${dragOver ? 'dms-image-uploader__dropzone--active' : ''}`}
                    onDragOver={(e) => { e.preventDefault(); if (!disabled) setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={handleDrop}
                    onClick={() => { if (!disabled) inputRef.current?.click(); }}
                    role="button"
                    tabIndex={disabled ? -1 : 0}
                    aria-disabled={disabled}
                    onKeyDown={(event) => {
                        if (!disabled && (event.key === 'Enter' || event.key === ' ')) {
                            event.preventDefault();
                            inputRef.current?.click();
                        }
                    }}
                >
                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                        <circle cx="8.5" cy="8.5" r="1.5"/>
                        <polyline points="21 15 16 10 5 21"/>
                    </svg>
                    <span>{copy.dropzone}</span>
                    <span className="dms-image-uploader__hint">{copy.hint}</span>
                </div>
            )}
            <input
                ref={inputRef}
                type="file"
                accept={accept}
                onChange={handleChange}
                disabled={disabled}
                style={{ display: 'none' }}
            />
            {uploading && <div className="dms-image-uploader__progress">{copy.uploading}</div>}
            {error && <div className="dms-image-uploader__error">{error}</div>}
        </div>
    );
};
