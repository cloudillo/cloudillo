const createJestConfig = require('../../jest.config.base.cjs')

// jsdom for `DOMParser` (sanitizeAttribution). jsdom lacks `TextEncoder`, which react-router
// (pulled in via @cloudillo/react) touches at load time, so reuse libs/react's polyfill.
module.exports = createJestConfig({
	testEnvironment: 'jsdom',
	setupFiles: ['<rootDir>/../../libs/react/jest.setup.cjs']
})
