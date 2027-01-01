// A US product has one barcode written several ways: 12 digits on the pack (UPC-A), 13 with a
// leading zero in the food database, and 8 on small packs (UPC-E). Without one way of writing
// them, a food saved from one is not recognised from another.

/** True when the last digit is the check digit for the ones before it. */
function checksOut(code: string): boolean {
  const sum = [...code.slice(0, -1)].reverse().reduce((t, d, i) => t + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === Number(code.at(-1));
}

/** The 12 digits an 8-digit UPC-E stands for, or null if it isn't one. */
function expandUpcE(code: string): string | null {
  if (!/^[01]\d{7}$/.test(code)) return null;
  const [s, a, b, c, d, e, last, check] = code;
  const body =
    last <= "2" ? `${a}${b}${last}0000${c}${d}${e}` : last === "3" ? `${a}${b}${c}00000${d}${e}` : last === "4" ? `${a}${b}${c}${d}00000${e}` : `${a}${b}${c}${d}${e}0000${last}`;
  const full = `${s}${body}${check}`;
  return checksOut(full) ? full : null;
}

/** The one way jub writes a barcode: digits only, 13 of them for US products. */
export function canonicalBarcode(code: string): string {
  const digits = code.replace(/\D/g, "");
  if (digits.length === 12) return `0${digits}`;
  if (digits.length === 14 && digits.startsWith("0")) return digits.slice(1);
  // Eight digits can also be a code of their own (EAN-8), but those never start with 0 outside a
  // shop's own labels, so that is a short US code. Any other is only expanded when it can't be EAN-8.
  if (digits.length === 8 && (digits.startsWith("0") || !checksOut(digits))) {
    const full = expandUpcE(digits);
    if (full) return `0${full}`;
  }
  return digits;
}

/** Every way the same barcode may have been saved before there was one, to look them all up. */
export function barcodeForms(code: string): string[] {
  const one = canonicalBarcode(code);
  const forms = [one, code.replace(/\D/g, "")];
  if (one.length === 13) forms.push(`0${one}`);
  if (one.length === 13 && one.startsWith("0")) {
    const upc = one.slice(1);
    forms.push(upc);
    // The short form, when this one has it: each of the four ways to shorten, kept if it expands back.
    const m = upc.slice(1, 6);
    const p = upc.slice(6, 11);
    for (const six of [m.slice(0, 2) + p.slice(2) + m[2], `${m.slice(0, 3)}${p.slice(3)}3`, `${m.slice(0, 4)}${p[4]}4`, m + p[4]]) {
      const short = upc[0] + six + upc[11];
      if (canonicalBarcode(short) === one) forms.push(short);
    }
  }
  return [...new Set(forms)];
}
