// Маршруты приложения (hash-роутинг: работает на любом статическом хостинге).

export const TABS = [
  { id: 'home', path: '/', title: 'Главная', icon: 'home' },
  { id: 'learn', path: '/learn', title: 'Уроки', icon: 'book' },
  { id: 'cube', path: '/cube', title: 'Мой кубик', icon: 'cube' },
  { id: 'train', path: '/train', title: 'Тренировка', icon: 'target' },
];

/**
 * screen — имя модуля в js/screens/, tab — подсвеченная вкладка,
 * root — корень вкладки (без кнопки «Назад»), tabbar:false — скрыть нижнюю панель.
 */
export const ROUTES = [
  { path: '/', screen: 'home', tab: 'home', root: true },
  { path: '/learn', screen: 'lessons', tab: 'learn', root: true },
  { path: '/learn/:id', screen: 'lesson', tab: 'learn' },
  { path: '/algs', screen: 'algorithms', tab: 'learn' },
  { path: '/cube', screen: 'cube', tab: 'cube', root: true },
  { path: '/cube/scan', screen: 'scan', tab: 'cube', tabbar: false },
  { path: '/cube/manual', screen: 'manual', tab: 'cube', tabbar: false },
  { path: '/solve', screen: 'solve', tab: 'cube', tabbar: false },
  { path: '/train', screen: 'train', tab: 'train', root: true },
  { path: '/practice/:stage', screen: 'practice', tab: 'train', tabbar: false },
  { path: '/play', screen: 'play', tab: 'train', tabbar: false },
  { path: '/timer', screen: 'timer', tab: 'train', tabbar: false },
  { path: '/settings', screen: 'settings', tab: null },
];

/** Разобрать текущий hash: «#/learn/intro?x=1» → {path, params, query, route}. */
export function parseHash(hash) {
  const raw = String(hash || '').replace(/^#/, '') || '/';
  const [pathPart, queryPart = ''] = raw.split('?');
  const path = pathPart.startsWith('/') ? pathPart : '/' + pathPart;
  const query = Object.fromEntries(new URLSearchParams(queryPart));
  for (const route of ROUTES) {
    const params = matchPath(route.path, path);
    if (params) return { path, params, query, route };
  }
  return { path, params: {}, query, route: null };
}

/**
 * Раскодировать часть адреса. Испорченная %-последовательность (обрезанная ссылка вроде
 * «#/learn/%E0%A4%A») не роняет приложение: остаётся как есть, и экран честно скажет,
 * что такого урока нет.
 */
function decodeSegment(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function matchPath(pattern, path) {
  const a = pattern.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeSegment(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

/** Собрать hash из пути и параметров запроса. */
export function buildHash(path, query) {
  const q = query && Object.keys(query).length ? '?' + new URLSearchParams(query).toString() : '';
  return '#' + path + q;
}
