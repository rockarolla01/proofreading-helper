import { describe, expect, test } from 'vitest';
import { parseXml, validate, type XElement, type XText } from '../../src/core/index.js';
import { fixture } from '../helpers.js';

function ok(src: string) {
  const r = parseXml(src);
  if (!r.ok) throw new Error(r.errors[0]!.message);
  return r.doc;
}

describe('position-tracking parser', () => {
  test('element, attribute, text and end-tag ranges are exact', () => {
    const src = `<p class="x" id='y'>a<i>b</i></p>`;
    const p = ok(src).root;
    expect(src.slice(p.startTag.from, p.startTag.to)).toBe(`<p class="x" id='y'>`);
    expect(src.slice(p.endTag!.from, p.endTag!.to)).toBe('</p>');
    expect(src.slice(p.content.from, p.content.to)).toBe('a<i>b</i>');
    const [cls, id] = p.attrs;
    expect(src.slice(cls!.range.from, cls!.range.to)).toBe('class="x"');
    expect(src.slice(id!.valueRange.from, id!.valueRange.to)).toBe('y');
    const i = p.children[1] as XElement;
    expect(src.slice(i.range.from, i.range.to)).toBe('<i>b</i>');
  });

  test('entities and character references are separate segments', () => {
    const src = '<p>a &amp; b&#160;c&#x2014;</p>';
    const t = ok(src).root.children[0] as XText;
    expect(t.value).toBe('a & b c—');
    expect(t.segments.map((g) => src.slice(g.from, g.to))).toEqual(['a ', '&amp;', ' b', '&#160;', 'c', '&#x2014;']);
    expect(t.segments.filter((g) => g.isRef).length).toBe(3);
  });

  test('comments, processing instructions, CDATA and doctype keep their ranges', () => {
    const src = '<?xml version="1.0"?>\n<!DOCTYPE html [<!ENTITY x "]>">]>\n<r><!-- c --><?pi x?><![CDATA[<z>]]></r>';
    const doc = ok(src);
    const kinds = doc.children.map((c) => c.kind);
    expect(kinds).toEqual(['pi', 'text', 'doctype', 'text', 'element']);
    const r = doc.root;
    expect(r.children.map((c) => src.slice(c.range.from, c.range.to))).toEqual(['<!-- c -->', '<?pi x?>', '<![CDATA[<z>]]>']);
  });

  test('self-closing elements have no end tag and an empty content range', () => {
    const src = '<p>a<br/>b<img src="x.jpg" /></p>';
    const p = ok(src).root;
    const br = p.children[1] as XElement;
    expect(br.endTag).toBeNull();
    expect(br.content).toEqual({ from: br.startTag.to, to: br.startTag.to });
    expect(src.slice(br.range.from, br.range.to)).toBe('<br/>');
  });

  test('namespaces are resolved for elements and attributes', () => {
    const src = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><a epub:type="noteref"/><svg xmlns="http://www.w3.org/2000/svg"/></html>';
    const root = ok(src).root;
    expect(root.ns).toBe('http://www.w3.org/1999/xhtml');
    const a = root.children[0] as XElement;
    expect(a.attrs[0]!.ns).toBe('http://www.idpf.org/2007/ops');
    expect(a.attrs[0]!.local).toBe('type');
    expect((root.children[1] as XElement).ns).toBe('http://www.w3.org/2000/svg');
  });

  test('CRLF sources keep string offsets', () => {
    const src = '<p>\r\n  a<i>b</i>\r\n</p>';
    const i = ok(src).root.children[1] as XElement;
    expect(src.slice(i.range.from, i.range.to)).toBe('<i>b</i>');
  });

  test('every node range of a real chapter reproduces the source', () => {
    const src = fixture('xhtml/Section0019.xhtml');
    const doc = ok(src);
    // Concatenating the top-level nodes gives back the whole source, and the same holds recursively.
    expect(doc.children.map((c) => src.slice(c.range.from, c.range.to)).join('')).toBe(src);
    const check = (el: XElement) => {
      const inner = el.children.map((c) => src.slice(c.range.from, c.range.to)).join('');
      expect(inner).toBe(src.slice(el.content.from, el.content.to));
      for (const c of el.children) if (c.kind === 'element') check(c);
    };
    check(doc.root);
  });
});

describe('well-formedness errors', () => {
  test('mismatched tag reports line and column', () => {
    const errors = validate('<p>\n<i>x</p>');
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]!.line).toBe(2);
    expect(errors[0]!.code).toBe('xml/not-well-formed');
  });

  test('undefined named entity is explained and points at the entity', () => {
    const src = '<p>a&nbsp;b</p>';
    const [e] = validate(src);
    expect(e!.code).toBe('xml/undefined-entity');
    expect(e!.params).toEqual({ name: 'nbsp' });
    expect(e!.message).toMatch(/Undefined entity &nbsp;/);
    expect(src.slice(e!.from, e!.to)).toBe('&nbsp;');
    expect(e!.column).toBe(5);
  });

  test('duplicate attributes, unbound prefixes and unclosed tags are errors', () => {
    expect(validate('<p a="1" a="2">x</p>')).not.toHaveLength(0);
    expect(validate('<e:p>x</e:p>')).not.toHaveLength(0);
    expect(validate('<p>x')).not.toHaveLength(0);
    expect(parseXml('<p>x').ok).toBe(false);
  });

  test('a valid document has no errors', () => {
    expect(validate(fixture('xhtml/Section0072.xhtml'))).toEqual([]);
  });
});
