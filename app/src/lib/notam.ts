// Парсер вставленного НОТАМ-брифинга: блоки NOTAM -> стояночные закрытия.
// Поддерживает FAA-формат (заголовок + секция E) и "голые" условия (STANDS ... CLSD).
// Прагматичный v0.2: разворачивает числовые диапазоны (52-56A -> 52..56 + 56A),
// списки через запятую; игнорирует ВПП/ТВУ (не стоянки).

export interface NotamClosure {
  id: string;
  designators: string[];
  raw: string;
}

const STAND_SEQ_RE =
  /STANDS?\s*((?:[0-9]{1,3}[A-Z]?)(?:\s*(?:-|TO|,|AND|THRU)\s*[0-9]{1,3}[A-Z]?)*)/gi;

function expandTokenSeq(seq: string): string[] {
  // "52-56A", "23A", "23A, 24, 25"
  const tokens = seq.split(/,|\s+(?:-|TO|AND|THRU)\s*/i).map((t) => t.trim().toUpperCase()).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i];
    const nxt = tokens[i + 1];
    const mC = cur.match(/^(\d{1,3})([A-Z]?)$/);
    const mN = nxt?.match(/^(\d{1,3})([A-Z]?)$/);
    if (mC && mN && !mC[2] && !mN[2] && Number(mN[1]) > Number(mC[1])) {
      // числовой диапазон 52-56 (границы включительно)
      for (let n = Number(mC[1]); n <= Number(mN[1]); n++) out.push(String(n));
      i++;
      continue;
    }
    out.push(cur);
  }
  return out;
}

export function parseNotamBrief(text: string): NotamClosure[] {
  const blocks = text.split(/(?=[A-Z]\d{4}\/\d{2}\b)/);
  const closures: NotamClosure[] = [];
  for (const block of blocks) {
    const idm = block.match(/\b([A-Z]\d{4}\/\d{2})\b/);
    if (!idm) continue;
    const up = block.toUpperCase();
    const isClosure = /\bCLSD\b|\bCLOSED\b|U\/S|\bUNAVBL\b|\bPROHIBIT\b/.test(up);
    if (!isClosure) continue;
    const designators = new Set<string>();
    for (const m of up.matchAll(STAND_SEQ_RE)) {
      for (const d of expandTokenSeq(m[1])) designators.add(d);
    }
    if (designators.size) {
      closures.push({ id: idm[1], designators: [...designators].sort(), raw: block.trim().slice(0, 500) });
    }
  }
  return closures;
}
