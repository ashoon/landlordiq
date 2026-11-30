import { defineConfig } from 'vitest/config'

// Tests cover the plain-JS data modules in src/data/ (no browser needed)
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
  },
})
