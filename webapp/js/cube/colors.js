// Цвета наклеек: отображение и русские названия.

export const COLOR_INFO = {
  w: { hex: '#ffffff', label: 'Б', m: 'белый', n: 'белое', f: 'белая', gen: 'белого', prefix: 'бело' },
  y: { hex: '#ffd500', label: 'Ж', m: 'жёлтый', n: 'жёлтое', f: 'жёлтая', gen: 'жёлтого', prefix: 'жёлто' },
  r: { hex: '#d0202e', label: 'К', m: 'красный', n: 'красное', f: 'красная', gen: 'красного', prefix: 'красно' },
  o: { hex: '#ff7a00', label: 'О', m: 'оранжевый', n: 'оранжевое', f: 'оранжевая', gen: 'оранжевого', prefix: 'оранжево' },
  g: { hex: '#00a651', label: 'З', m: 'зелёный', n: 'зелёное', f: 'зелёная', gen: 'зелёного', prefix: 'зелёно' },
  b: { hex: '#1460d6', label: 'С', m: 'синий', n: 'синее', f: 'синяя', gen: 'синего', prefix: 'сине' },
};

/** Название грани по-русски (для «держите … к себе»). */
export const FACE_NAMES = {
  U: 'верх', D: 'низ', F: 'перед', B: 'зад', R: 'правая сторона', L: 'левая сторона',
};

const ORDER = ['w', 'y', 'r', 'o', 'g', 'b'];

function sortColors(colors) {
  // Белый/жёлтый первыми, дальше — как передано.
  const first = colors.filter((c) => c === 'w' || c === 'y');
  const rest = colors.filter((c) => c !== 'w' && c !== 'y');
  return [...first.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)), ...rest];
}

/**
 * Составное название цвета детали: «бело-красное» (род n — ребро),
 * «бело-красно-зелёный» (род m — угол).
 */
export function compoundColorName(colors, gender = 'n') {
  const list = sortColors([...colors]);
  const last = list[list.length - 1];
  const head = list.slice(0, -1).map((c) => COLOR_INFO[c].prefix);
  return [...head, COLOR_INFO[last][gender]].join('-');
}

/** «бело-красное ребро», «бело-красно-зелёный угол», «белый центр». */
export function pieceName(colors) {
  if (colors.length === 1) return COLOR_INFO[colors[0]].m + ' центр';
  if (colors.length === 2) return compoundColorName(colors, 'n') + ' ребро';
  return compoundColorName(colors, 'm') + ' угол';
}

export function colorName(c, gender = 'm') {
  return COLOR_INFO[c][gender];
}
