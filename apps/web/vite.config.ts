import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

const sharedSrc = path.resolve(__dirname, '../../packages/shared/src');

export default defineConfig({
    base: './',
    plugins: [react()],
    resolve: {
        alias: {
            '@dms/shared': sharedSrc
        }
    },
    optimizeDeps: {
        exclude: ['@dms/ui']
    },
    build: {
        commonjsOptions: {
            include: [/packages\/ui/, /node_modules/],
            transformMixedEsModules: true
        },
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (!id.includes('node_modules')) return undefined;
                    if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler)\//.test(id)) {
                        return 'vendor-react';
                    }
                    if (id.includes('@tanstack')) return 'vendor-data';
                    if (/node_modules\/(i18next|react-i18next)\//.test(id)) return 'vendor-i18n';
                    if (/node_modules\/(react-hook-form|@hookform|zod)\//.test(id)) return 'vendor-forms';
                    if (/node_modules\/(@dnd-kit|react-grid-layout|react-use|cmdk|driver\.js|lucide-react)\//.test(id)) {
                        return 'vendor-ui';
                    }
                    return 'vendor';
                }
            }
        }
    },
    server: {
        port: 5173,
        proxy: {
            '/api': {
                target: 'http://localhost:3000',
                changeOrigin: true
            },
            '/uploads': {
                target: 'http://localhost:3000',
                changeOrigin: true
            }
        }
    }
})
