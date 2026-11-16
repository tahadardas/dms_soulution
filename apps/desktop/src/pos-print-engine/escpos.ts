/**
 * POS Print Engine - ESC/POS Binary Protocol Encoder
 * Monochrome 1-bit raster graphics (GS v 0), Paper Cutting, Cash Drawer Pulse, Kitchen Buzzer
 */

import { CutType } from './types';

export interface RasterBitmapInput {
    /** Image width in pixels, e.g. 576 or 512 */
    width: number;
    /** Image height in pixels */
    height: number;
    /** Raw pixel data in BGRA or RGBA format (4 bytes per pixel) */
    data: Buffer | Uint8Array;
    /** Format of raw data: 'bgra' (Electron NativeImage bitmap) or 'rgba' */
    format?: 'bgra' | 'rgba';
    /** Luminance threshold (0-255). Pixels darker than threshold become black (bit=1). Default: 180 */
    threshold?: number;
    /** Optional dithering using Floyd-Steinberg algorithm */
    dither?: boolean;
}

export interface EscPosEncodeOptions {
    feedLinesBeforeCut?: number;
    cutType?: CutType;
    openCashDrawer?: boolean;
    buzzer?: boolean;
    /** Maximum vertical slice height per GS v 0 command to prevent printer RAM buffer overflow. Default: 512 lines */
    chunkHeight?: number;
}

export class EscPosEncoder {
    /** ESC @ - Initialize printer */
    static readonly INIT = Buffer.from([0x1B, 0x40]);

    /** ESC 2 - Select default line spacing (1/6 inch) */
    static readonly DEFAULT_LINE_SPACING = Buffer.from([0x1B, 0x32]);

    /** ESC 3 0 - Set line spacing to 0 dots for contiguous raster bands */
    static readonly ZERO_LINE_SPACING = Buffer.from([0x1B, 0x33, 0x00]);

    /** ESC p 0 25 250 - Kick cash drawer 1 (pin 2) with 50ms ON / 500ms OFF pulse */
    static readonly CASH_DRAWER_PULSE = Buffer.from([0x1B, 0x70, 0x00, 0x19, 0xFA]);

    /** ESC B 3 2 - Kitchen buzzer alert (beep 3 times, duration 2) */
    static readonly KITCHEN_BUZZER = Buffer.from([0x1B, 0x42, 0x03, 0x02]);

    /**
     * Generate paper cut buffer
     */
    static createCutBuffer(cutType: CutType = 'partial', feedLines: number = 4): Buffer {
        if (cutType === 'none') {
            return Buffer.alloc(0);
        }

        const buffers: Buffer[] = [];
        // Feed lines before cutting
        if (feedLines > 0) {
            buffers.push(Buffer.from(new Array(feedLines).fill(0x0A)));
        }

        // GS V 66 0 (partial cut) or GS V 65 0 (full cut)
        const cutCode = cutType === 'full' ? 0x41 : 0x42;
        buffers.push(Buffer.from([0x1D, 0x56, cutCode, 0x00]));

        return Buffer.concat(buffers);
    }

    /**
     * Convert raw BGRA/RGBA pixels into 1-bit monochrome ESC/POS raster command (GS v 0)
     */
    static encodeRasterBitmap(input: RasterBitmapInput, options: EscPosEncodeOptions = {}): Buffer {
        const { width, height, data, format = 'bgra', threshold = 180, dither = false } = input;
        const chunkHeight = options.chunkHeight || 512;
        const feedLines = options.feedLinesBeforeCut !== undefined ? options.feedLinesBeforeCut : 4;
        const cutType = options.cutType || 'partial';

        const bytesWidth = Math.ceil(width / 8);
        const commandBuffers: Buffer[] = [];

        // 1. Initialize
        commandBuffers.push(this.INIT);

        // 2. Open Cash Drawer if requested (at the start of print)
        if (options.openCashDrawer) {
            commandBuffers.push(this.CASH_DRAWER_PULSE);
        }

        // 3. Sound buzzer if requested (e.g. kitchen alert)
        if (options.buzzer) {
            commandBuffers.push(this.KITCHEN_BUZZER);
        }

        // 4. Set line spacing to 0 for seamless vertical raster rendering
        commandBuffers.push(this.ZERO_LINE_SPACING);

        // Prepare grayscale buffer for dithering or thresholding
        const gray = new Float32Array(width * height);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const pixelIdx = (y * width + x) * 4;
                let r: number, g: number, b: number, a: number;
                if (format === 'bgra') {
                    b = data[pixelIdx];
                    g = data[pixelIdx + 1];
                    r = data[pixelIdx + 2];
                    a = data[pixelIdx + 3];
                } else {
                    r = data[pixelIdx];
                    g = data[pixelIdx + 1];
                    b = data[pixelIdx + 2];
                    a = data[pixelIdx + 3];
                }

                // If transparent / semi-transparent background, treat as white
                if (a < 64) {
                    gray[y * width + x] = 255;
                } else {
                    // Standard luminance formula: 0.299 R + 0.587 G + 0.114 B
                    gray[y * width + x] = 0.299 * r + 0.587 * g + 0.114 * b;
                }
            }
        }

        // Apply Floyd-Steinberg dithering if enabled
        if (dither) {
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const currentIdx = y * width + x;
                    const oldPixel = gray[currentIdx];
                    const newPixel = oldPixel < threshold ? 0 : 255;
                    gray[currentIdx] = newPixel;
                    const quantError = oldPixel - newPixel;

                    if (x + 1 < width) {
                        gray[currentIdx + 1] += quantError * (7 / 16);
                    }
                    if (y + 1 < height) {
                        if (x - 1 >= 0) {
                            gray[(y + 1) * width + (x - 1)] += quantError * (3 / 16);
                        }
                        gray[(y + 1) * width + x] += quantError * (5 / 16);
                        if (x + 1 < width) {
                            gray[(y + 1) * width + (x + 1)] += quantError * (1 / 16);
                        }
                    }
                }
            }
        }

        // 5. Slice into vertical bands to protect printer memory from overflowing on long receipts
        for (let yOffset = 0; yOffset < height; yOffset += chunkHeight) {
            const currentBandHeight = Math.min(chunkHeight, height - yOffset);
            const bandBytes = Buffer.alloc(bytesWidth * currentBandHeight, 0);

            for (let row = 0; row < currentBandHeight; row++) {
                const actualY = yOffset + row;
                const rowByteOffset = row * bytesWidth;

                for (let colByte = 0; colByte < bytesWidth; colByte++) {
                    let byteVal = 0;
                    for (let bit = 0; bit < 8; bit++) {
                        const actualX = colByte * 8 + bit;
                        if (actualX < width) {
                            const pixelGray = gray[actualY * width + actualX];
                            const isBlack = dither ? (pixelGray < 128) : (pixelGray < threshold);
                            if (isBlack) {
                                byteVal |= (1 << (7 - bit));
                            }
                        }
                    }
                    bandBytes[rowByteOffset + colByte] = byteVal;
                }
            }

            // ESC/POS GS v 0 m xL xH yL yH
            // m = 0 (normal 203x203 DPI)
            const header = Buffer.from([
                0x1D, 0x76, 0x30, 0x00,
                bytesWidth & 0xFF,
                (bytesWidth >> 8) & 0xFF,
                currentBandHeight & 0xFF,
                (currentBandHeight >> 8) & 0xFF
            ]);

            commandBuffers.push(header);
            commandBuffers.push(bandBytes);
        }

        // 6. Reset line spacing to standard
        commandBuffers.push(this.DEFAULT_LINE_SPACING);

        // 7. Paper cut
        commandBuffers.push(this.createCutBuffer(cutType, feedLines));

        return Buffer.concat(commandBuffers);
    }
}
