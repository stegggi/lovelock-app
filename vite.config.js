import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  define: { global: 'globalThis' },
  optimizeDeps: {
    include: ['@web3modal/react', '@web3modal/ethereum', 'wagmi', 'ethers']
  }
})
