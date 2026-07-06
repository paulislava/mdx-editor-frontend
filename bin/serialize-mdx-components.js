#!/usr/bin/env node

import { generateComponentsTypes } from '@sberdevices/mdx-editor-frontend/components';

generateComponentsTypes().catch(console.error);
