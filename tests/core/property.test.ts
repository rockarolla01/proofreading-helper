/**
 * Property tests (ARCHITECTURE §10): random sequences of insert / delete / toggle / split / merge.
 * Invariants after every step:
 *  - the result is well-formed;
 *  - the display text equals the same edit applied to a plain model of the display;
 *  - no removable empty formatting element is created;
 *  - every id, and every a / img / br, is still there;
 *  - all changes lie inside the edited block(s).
 */
import fc from 'fast-check';
import { describe, test } from 'vitest';
import { ctxBody } from '../helpers.js';
import { BODY, opArb, step } from './edit-model.js';

describe('property tests', () => {
  test('random edit sequences keep every invariant', () => {
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 10 }), (ops) => {
        let ctx = ctxBody(BODY);
        for (const op of ops) ctx = step(ctx, op);
      }),
      { numRuns: Number(process.env.EPW_PROP_RUNS ?? 400) },
    );
  });
});
