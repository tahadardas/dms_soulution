import React, { useRef, useState } from 'react';

interface ImageUploaderProps {
    currentImage?: string | null;
    onUpload: (file: File) => void;
    onRemove: () => void;
    uploading?: boolean;
    accept?: string;
    maxSizeMB?: number;
}

export const ImageUploader: React.FC<ImageUploaderProps> = ({
    currentImage,
    onUpload,
    onRemove,
    uploading = false,
    accept = 'image/jpeg,image/png,image/webp,image/gif',
    maxSizeMB = 5
}) => {
    const inputRef = useRef<HTMLInputElement>(null);
    const [dragOver, setDragOver] = useState(false);
    const [error, setError] = useState('');

    const handleFile = (file: File) => {
        setError('');
        if (!file.type.startsWith('image/')) {
            setError('Please select an image file');
            return;
        }
        if (file.size > maxSizeMB * 1024 * 1024) {
            setError(`File too large (max ${maxSizeMB}MB)`);
            return;
        }
        onUpload(file);
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files[0];
        if (file) handleFile(file);
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) handleFile(file);
    };

    return (
        <div className="dms-image-uploader">
            {currentImage ? (
                <div className="dms-image-uploader__preview">
                    <img src={currentImage} alt="Product" />
                    <div className="dms-image-uploader__overlay">
                        <button
                            type="button"
                            className="dms-image-uploader__btn"
                            onClick={() => inputRef.current?.click()}
                            disabled={uploading}
                        >
                            Replace
                        </button>
                        <button
                            type="button"
                            className="dms-image-uploader__btn dms-image-uploader__btn--danger"
                            onClick={onRemove}
                            disabled={uploading}
                        >
                            Remove
                        </button>
                    </div>
                </div>
            ) : (
                <div
                    className={`dms-image-uploader__dropzone ${dragOver ? 'dms-image-uploader__dropzone--active' : ''}`}
                    onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={handleDrop}
                    onClick={() => inputRef.current?.click()}
                >
                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                        <circle cx="8.5" cy="8.5" r="1.5"/>
                        <polyline points="21 15 16 10 5 21"/>
                    </svg>
                    <span>Click or drag image here</span>
                    <span className="dms-image-uploader__hint">JPG, PNG, WebP up to {maxSizeMB}MB</span>
                </div>
            )}
            <input
                ref={inputRef}
                type="file"
                accept={accept}
                onChange={handleChange}
                style={{ display: 'none' }}
            />
            {uploading && <div className="dms-image-uploader__progress">Uploading...</div>}
            {error && <div className="dms-image-uploader__error">{error}</div>}
        </div>
    );
};
