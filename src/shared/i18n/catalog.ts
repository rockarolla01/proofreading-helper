import type { MessageKey } from './en.js';
import type { Message } from './types.js';

/** A catalog has exactly the keys of the English one (`satisfies Catalog` rejects missing and extra keys). */
export type Catalog = { readonly [K in MessageKey]: Message };
