import type { LineageRule } from './lineage';

/** Where the current generation's migrations move data: a migration that copies or re-files rows adds its rule here. */
export const LINEAGE_RULES: readonly LineageRule[] = [];
