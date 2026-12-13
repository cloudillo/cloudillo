const createJestConfig = require('../../jest.config.base.cjs')

module.exports = createJestConfig({
	// The renderers inject into the DOM, so suites need a document.
	testEnvironment: 'jsdom',
	// jsdom lacks TextEncoder, which react-router (via @cloudillo/react) needs at import
	setupFiles: ['<rootDir>/../../libs/react/jest.setup.cjs']
})
