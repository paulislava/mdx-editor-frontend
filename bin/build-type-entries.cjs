const { copyFileSync } = require('node:fs');
const { join } = require('node:path');

// One declaration source serves ESM and CommonJS type-only imports.
copyFileSync(join(__dirname, '../dist/types.d.ts'), join(__dirname, '../dist/types.d.cts'));
