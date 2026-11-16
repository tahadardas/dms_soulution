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
