import { defineConfig } from 'vite'
export default defineConfig({
  server: {
    proxy: { '/api': { target: 'http://127.0.0.1:7878', ws: true } },
    fs: {
      deny: [
        '**/.zentauri/**',
        '**/.env*',
        '**/*.{crt,pem}',
        '**/.git/**',
        '**/secrets/**',
        '**/backups/**',
        '**/*credentials*.json',
        '**/*.key',
      ],
    },
  },
})
