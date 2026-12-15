#!/bin/zsh
# Cube Coach — запуск двойным щелчком на macOS.
# Открывает страницу настройки в браузере и запускает бота. Окно не закрывайте:
# бот отвечает, пока оно открыто. Остановить — Ctrl+C.

cd "${0:A:h}" || exit 1

pause_before_exit() {
  echo ""
  read -k1 "?Нажмите любую клавишу, чтобы закрыть окно…" 2>/dev/null
  echo ""
}

# При запуске из Finder PATH бывает коротким — добавим обычные места установки Node.
for dir in /opt/homebrew/bin /usr/local/bin "$HOME/.volta/bin" "$HOME/.asdf/shims" "$HOME/.local/share/fnm/aliases/default/bin"; do
  [[ -d "$dir" && ":$PATH:" != *":$dir:"* ]] && PATH="$PATH:$dir"
done
if ! command -v node >/dev/null 2>&1 && [[ -d "$HOME/.nvm/versions/node" ]]; then
  latest=$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1)
  [[ -n "$latest" ]] && PATH="$PATH:$HOME/.nvm/versions/node/$latest/bin"
fi
export PATH

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Для Cube Coach нужна программа Node.js (бесплатная)."
  echo "Скачайте её с https://nodejs.org (кнопка LTS), установите и запустите этот файл ещё раз."
  pause_before_exit
  exit 1
fi

major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)
if [[ -z "$major" || "$major" -lt 20 ]]; then
  echo ""
  echo "Нужна более новая версия Node.js (20 или новее), сейчас: $(node -v 2>/dev/null)."
  echo "Скачайте свежую версию с https://nodejs.org и запустите этот файл ещё раз."
  pause_before_exit
  exit 1
fi

node server/index.js "$@"
code=$?
# 0 — остановили сами, 130 — Ctrl+C. Иначе дадим прочитать сообщение.
if [[ $code -ne 0 && $code -ne 130 ]]; then
  pause_before_exit
fi
exit $code
