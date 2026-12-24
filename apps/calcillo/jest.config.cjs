const createJestConfig = require('../../jest.config.base.cjs')

module.exports = createJestConfig({
	// jsdom lacks TextEncoder/TextDecoder, which react-router needs at import time
	setupFiles: ['<rootDir>/../../libs/react/jest.setup.cjs'],
	// the base config only knows about `.ts`
	testMatch: ['**/__tests__/**/*.test.ts', '**/__tests__/**/*.test.tsx'],
	extensionsToTreatAsEsm: ['.ts', '.tsx'],
	moduleNameMapper: {
		// `app.tsx` imports the styles; the bare package is one too
		'(\\.css|^@symbion/opalui)$': '<rootDir>/../../shell/jest.css-stub.cjs',
		'^~/(.*)$': '<rootDir>/$1',
		'^(\\.{1,2}/.*)\\.js$': '$1'
	}
})
