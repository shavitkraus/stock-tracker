// Arithmetic in amount fields (spec §8.9): `18+100` → 118. A small recursive-descent parser;
// never eval / Function.
//   expr   := term (('+' | '-') term)*
//   term   := factor (('*' | '/') factor)*
//   factor := ('+' | '-') factor | number | '(' expr ')'
import { Decimal } from './money';

export type ExprResult = { ok: true; value: Decimal } | { ok: false; error: string; position: number };

class ParseError extends Error {
  readonly position: number;
  constructor(message: string, position: number) {
    super(message);
    this.position = position;
  }
}

export function evaluateExpression(input: string): ExprResult {
  // Accept typographic minus/multiply/divide signs and thousands separators in numbers.
  const text = input.replace(/[−–]/g, '-').replace(/[××]/g, '*').replace(/÷/g, '/');
  let pos = 0;

  const skip = () => {
    while (pos < text.length && /\s/.test(text[pos]!)) pos++;
  };
  const peek = () => {
    skip();
    return text[pos];
  };

  function number(): Decimal {
    skip();
    const m = /^(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?/.exec(text.slice(pos));
    if (!m || m[0] === '') throw new ParseError('Expected a number', pos);
    pos += m[0].length;
    return new Decimal(m[0].replace(/,/g, ''));
  }

  function factor(): Decimal {
    const c = peek();
    if (c === '+') {
      pos++;
      return factor();
    }
    if (c === '-') {
      pos++;
      return factor().neg();
    }
    if (c === '(') {
      pos++;
      const v = expr();
      if (peek() !== ')') throw new ParseError('Missing )', pos);
      pos++;
      return v;
    }
    return number();
  }

  function term(): Decimal {
    let v = factor();
    for (;;) {
      const c = peek();
      if (c === '*') {
        pos++;
        v = v.times(factor());
      } else if (c === '/') {
        pos++;
        const at = pos;
        const d = factor();
        if (d.isZero()) throw new ParseError('Division by zero', at);
        v = v.div(d);
      } else return v;
    }
  }

  function expr(): Decimal {
    let v = term();
    for (;;) {
      const c = peek();
      if (c === '+') {
        pos++;
        v = v.plus(term());
      } else if (c === '-') {
        pos++;
        v = v.minus(term());
      } else return v;
    }
  }

  try {
    if (peek() === undefined) return { ok: false, error: 'Empty', position: 0 };
    const value = expr();
    if (peek() !== undefined) throw new ParseError('Unexpected character', pos);
    return { ok: true, value };
  } catch (err) {
    if (err instanceof ParseError) return { ok: false, error: err.message, position: err.position };
    throw err;
  }
}
