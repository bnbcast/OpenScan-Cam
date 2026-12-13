// Regression tests for the math-engine DoS guard (U28 audit): the guard
// previously failed open — `9^9^9` hung simplify() forever and digit-prefixed
// allocators like `2range(1,100000)` bypassed the \b denylist. These inputs
// must return an error quickly, never hang or allocate unbounded results.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseStructuredDocumentFields,
  solveMathExpression,
  translateOfflineText,
} from '../src/services/offlineSmartEngine';

describe('solveMathExpression — normal cases still work', () => {
  it('evaluates arithmetic with a subset mathjs instance', () => {
    assert.equal(solveMathExpression('2+3*4').result, '14');
    assert.equal(solveMathExpression('10/4').result, '2.5');
    assert.equal(solveMathExpression('(2^3)^2').result, '64');
  });

  it('supports sqrt/pi/functions from the subset', () => {
    const r = solveMathExpression('sqrt(9)+pi*2^3');
    assert.ok(Math.abs(Number(r.result) - 28.132741) < 1e-4, r.result);
    const r2 = solveMathExpression('sin(0)+cos(0)+abs(-3)');
    assert.ok(Math.abs(Number(r2.result) - 4) < 1e-9, r2.result);
  });

  it('solves quadratic and linear equations (incl. digit-prefixed x)', () => {
    assert.match(solveMathExpression('x^2 - 5*x + 6 = 0').result, /x₁ = 3, x₂ = 2/);
    assert.equal(solveMathExpression('2x+4=10').result, 'x = 3');
  });

  it('handles percent expressions', () => {
    assert.equal(solveMathExpression('15% of 240').result, '36');
    assert.equal(solveMathExpression('200+10%').result, '200.1');
  });
});

describe('solveMathExpression — DoS guard regressions', () => {
  it('rejects chained powers instantly (was a >60s simplify hang)', () => {
    const t0 = Date.now();
    const r = solveMathExpression('9^9^9');
    assert.ok(Date.now() - t0 < 1000, 'must return fast');
    assert.ok(r.error, r.result);
  });

  it('rejects long percent chains fast (was cubic in simplify)', () => {
    const t0 = Date.now();
    const r = solveMathExpression('1%'.repeat(40));
    assert.ok(Date.now() - t0 < 1000, 'must return fast');
    assert.ok(r.result.length > 0);
  });

  it('blocks digit-prefixed allocators (2range, .5range, 2evaluate)', () => {
    for (const expr of ['2range(1,3)', '.5range(1,2)', '2evaluate("1+2")', 'range(1,3)', '2ones(2)']) {
      const r = solveMathExpression(expr);
      assert.ok(r.error, `${expr} should be blocked, got ${r.result}`);
    }
  });

  it('blocks resize/kron/matrix syntax', () => {
    for (const expr of ['resize([1],[3])', 'kron([1],[2])', 'matrix([[1,2]])', 'transpose([[1]])']) {
      const r = solveMathExpression(expr);
      assert.ok(r.error, `${expr} should be blocked, got ${r.result}`);
    }
  });

  it('caps constant exponents', () => {
    assert.ok(solveMathExpression('2^200').error);
    assert.ok(solveMathExpression('2^65').error);
    assert.equal(solveMathExpression('2^64').result, Number(2n ** 64n).toString());
  });

  it('rejects overlong input', () => {
    assert.ok(solveMathExpression('1+'.repeat(150)).error);
  });

  it('never throws on non-string input', () => {
    for (const bad of [null, undefined, 123, {}, []]) {
      const r = solveMathExpression(bad as unknown as string);
      assert.ok(r.error, String(bad));
    }
  });
});

describe('translateOfflineText', () => {
  it('translates contained phrases longest-first', () => {
    assert.equal(
      translateOfflineText('surat keterangan domisili', 'id_to_en'),
      'certificate of domicile'
    );
    assert.equal(
      translateOfflineText('certificate of domicile', 'en_to_id'),
      'surat keterangan domisili'
    );
  });

  it('segments overlaps leftmost-longest', () => {
    const out = translateOfflineText('total pembayaran lunas', 'id_to_en');
    assert.equal(out, 'total payment paid in full');
  });

  it('never throws on non-string input', () => {
    assert.equal(translateOfflineText(null as unknown as string, 'id_to_en'), '');
    assert.equal(translateOfflineText(undefined as unknown as string, 'en_to_id'), '');
  });
});

describe('parseStructuredDocumentFields', () => {
  it('extracts fields from text', () => {
    const f = parseStructuredDocumentFields(
      'NIK 3201051908990002 · Rp 125.000 · 17-08-2026 · admin@campus.ac.id'
    );
    assert.deepEqual(f.niks, ['3201051908990002']);
    assert.ok(f.currencies.length >= 1);
    assert.ok(f.dates.length >= 1);
    assert.deepEqual(f.emails, ['admin@campus.ac.id']);
  });

  it('returns empty fields for non-string input', () => {
    const empty = { niks: [], currencies: [], dates: [], emails: [], urls: [] };
    assert.deepEqual(parseStructuredDocumentFields(null as unknown as string), empty);
    assert.deepEqual(parseStructuredDocumentFields(''), empty);
  });
});
