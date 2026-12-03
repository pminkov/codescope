import { fileURLToPath } from 'node:url';

// Compiled server modules run one directory below the repository root.
export const REPOSITORY_DIRECTORY = new URL('../../', import.meta.url);
export const DEFAULT_DATA_DIRECTORY = fileURLToPath(new URL('.codescope', REPOSITORY_DIRECTORY));
