import { describe, expect, test } from 'vitest';
import { wordAtSource, wordSourceRanges, type EditContext } from '../../src/core/index.js';
import { ctxBody } from '../helpers.js';

/** The word at the first `|` of `marked` (removed before parsing), as display text and source slices. */
function at(body: string): { word: string | null; source: string[] } {
  const ctx: EditContext = ctxBody(body.replace('|', ''));
  const offset = ctx.source.indexOf(body.replace('|', '')) + body.indexOf('|');
  const w = wordAtSource(ctx.projection, offset);
  if (!w) return { word: null, source: [] };
  return {
    word: w.block.text.slice(w.start, w.end),
    source: wordSourceRanges(w).map((r) => ctx.source.slice(r.from, r.to)),
  };
}

describe('word at the caret (§8)', () => {
  test('inside a word, at its start and at its end', () => {
    expect(at('<p>one tw|o three</p>').word).toBe('two');
    expect(at('<p>one |two three</p>').word).toBe('two');
    expect(at('<p>one two| three</p>').word).toBe('two');
  });

  test('between two words the one on the right wins; spaces and punctuation alone have none', () => {
    expect(at('<p>one,|two</p>').word).toBe('two');
    expect(at('<p>one|, two</p>').word).toBe('one');
    expect(at('<p>one , |, two</p>').word).toBeNull();
  });

  test('Cyrillic, digits and interior apostrophes; hyphens split words', () => {
    expect(at('<p>Это сло|во</p>').word).toBe('слово');
    expect(at('<p>page 1|24</p>').word).toBe('124');
    expect(at('<p>don’|t go</p>').word).toBe('don’t');
    expect(at('<p>well-kn|own</p>').word).toBe('known');
    expect(at('<p>’tw|as</p>').word).toBe('twas');
  });

  test('a word across inline markup has a source range per piece', () => {
    expect(at('<p>w<i>o|r</i>d end</p>')).toEqual({ word: 'word', source: ['w', 'or', 'd'] });
    expect(at('<p>a <i>|word</i></p>')).toEqual({ word: 'word', source: ['word'] });
    expect(at('<p>a <i>word|</i> b</p>')).toEqual({ word: 'word', source: ['word'] });
  });

  test('a character reference is part of the word, also with the caret inside it', () => {
    expect(at('<p>caf&#2|33; ok</p>')).toEqual({ word: 'café', source: ['caf&#233;'] });
  });

  test('inside a tag or between blocks: no word', () => {
    expect(at('<p cl|ass="x">word</p>').word).toBeNull();
    expect(at('<p>one</p>|\n<p>two</p>').word).toBeNull();
  });

  test('an atomic marker ends a word', () => {
    expect(at('<p>end<span epub:type="pagebreak" id="page5"></span>ne|xt</p>').word).toBe('next');
  });
});
