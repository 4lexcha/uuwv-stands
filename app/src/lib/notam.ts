// Из брифинга извлекаем номера НОТАМ и явные закрытия стоянок.
export interface ParsedNotam {
  id: string;
  designators: string[];
  expiresAt?: number;
}

const NUMBER = /\d{1,3}[A-Z]?\b/.source;
const RANGE = String.raw`${NUMBER}(?:\s*(?:-|TO|THRU)\s*${NUMBER})?`;
const STAND_CLOSURE = new RegExp(
  String.raw`(?:\bAPN\s+VNUKOVO[\s-]+([1235])\s*:?\s*)?\bSTANDS?\s*(${RANGE}(?:\s*(?:,|AND)\s*${RANGE})*)\s+(?:(?:IS|ARE)\s+)?(?:CLSD|CLOSED|U/S|UNAVBL|PROHIBITED)\b`,
  'gi',
);

function expandRange(part: string): string[] {
  const match = part.trim().match(/^(\d{1,3})([A-Z]?)(?:\s*(?:-|TO|THRU)\s*(\d{1,3})([A-Z]?))?$/i);
  if (!match) return [];
  const [, first, firstSuffix, last, lastSuffix] = match;
  const result = [first + firstSuffix];
  if (!last) return result;
  if (first === last && firstSuffix && lastSuffix) {
    for (let code = firstSuffix.charCodeAt(0) + 1; code < lastSuffix.charCodeAt(0); code++) {
      result.push(first + String.fromCharCode(code));
    }
  } else {
    for (let number = Number(first) + 1; number <= Number(last); number++) {
      result.push(String(number));
    }
  }
  result.push(last + lastSuffix);
  return result;
}

function expirationTime(block: string): number | undefined {
  const [fields] = block.split(/(?:^|\s)E\)/im, 1);
  const stamp = fields.match(/(?:^|\s)C\)\s*(\d{10})(?:EST)?(?=\s|\)|$)/i)?.[1];
  if (!stamp) return undefined;
  const [year, month, day, hour, minute] = stamp.match(/\d{2}/g)!;
  const iso = `20${year}-${month}-${day}T${hour}:${minute}:00.000Z`;
  const time = Date.parse(iso);
  return Number.isFinite(time) && new Date(time).toISOString() === iso ? time : undefined;
}

export function parseNotamBrief(text: string): ParsedNotam[] {
  const notices: ParsedNotam[] = [];
  const blocks = text.split(/(?=^[ \t]*\(?[ \t]*[A-Z]\d{4}\/\d{2}\b)/im);
  for (const block of blocks) {
    const header = block.match(/^\s*\(?\s*([A-Z]\d{4}\/\d{2})\b([^\r\n]*)/i);
    if (!header) continue;

    const designators = new Set<string>();
    if (!/\bNOTAMC\b/i.test(header[2])) {
      for (const [, apron, sequence] of block.toUpperCase().matchAll(STAND_CLOSURE)) {
        const prefix = apron ? `VNKOVO${apron}/` : '';
        for (const part of sequence.split(/,|\bAND\b/i)) {
          for (const designator of expandRange(part)) designators.add(prefix + designator);
        }
      }
    }
    notices.push({
      id: header[1].toUpperCase(),
      designators: [...designators],
      expiresAt: expirationTime(block),
    });
  }
  return notices;
}
