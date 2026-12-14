#!/usr/bin/env node

import { generateComponentsTypes } from '@paulislava/mdx-editor-frontend/components';

generateComponentsTypes().catch(console.error);
