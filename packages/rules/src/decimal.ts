export class Rational {
  private constructor(
    readonly num: bigint,
    readonly den: bigint,
  ) {
    if (den === 0n) throw new Error('division by zero');
  }

  static fromInt(n: number | bigint): Rational {
    return new Rational(BigInt(n), 1n);
  }

  static fromNumber(n: number): Rational {
    if (Number.isInteger(n)) return Rational.fromInt(n);
    const s = n.toString();
    const [intPart, fracPart] = s.split('.');
    const digits = BigInt(`${intPart ?? '0'}${fracPart ?? ''}`);
    const scale = 10n ** BigInt((fracPart ?? '').length);
    return new Rational(digits, scale).reduce();
  }

  static of(num: bigint, den: bigint): Rational {
    return new Rational(num, den).reduce();
  }

  private reduce(): Rational {
    let a = this.num < 0n ? -this.num : this.num;
    let b = this.den;
    while (b !== 0n) {
      const t = a % b;
      a = b;
      b = t;
    }
    const g = a === 0n ? 1n : a;
    const sign = this.den < 0n ? -1n : 1n;
    return new Rational((this.num * sign) / g, (this.den * sign) / g);
  }

  add(o: Rational): Rational {
    return Rational.of(this.num * o.den + o.num * this.den, this.den * o.den);
  }

  sub(o: Rational): Rational {
    return Rational.of(this.num * o.den - o.num * this.den, this.den * o.den);
  }

  mul(o: Rational): Rational {
    return Rational.of(this.num * o.num, this.den * o.den);
  }

  div(o: Rational): Rational {
    if (o.num === 0n) throw new Error('division by zero');
    return Rational.of(this.num * o.den, this.den * o.num);
  }

  cmp(o: Rational): number {
    const l = this.num * o.den;
    const r = o.num * this.den;
    return l < r ? -1 : l > r ? 1 : 0;
  }

  isZero(): boolean {
    return this.num === 0n;
  }

  static readonly HUNDRED = Rational.fromInt(100);

  toFixedString(places: number): string {
    const scale = 10n ** BigInt(places);
    const scaled = (this.num * scale * 2n + this.den) / (2n * this.den);
    const neg = scaled < 0n;
    const abs = neg ? -scaled : scaled;
    const intPart = abs / scale;
    const frac = (abs % scale).toString().padStart(places, '0');
    return `${neg ? '-' : ''}${intPart.toString()}.${frac}`;
  }
}

export function pctOf(part: Rational, whole: Rational): Rational {
  return part.div(whole).mul(Rational.HUNDRED);
}
