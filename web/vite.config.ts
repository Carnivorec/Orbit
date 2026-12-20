import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  build: { target: 'es2022' },
  plugins: [react(), tailwindcss()],
})
