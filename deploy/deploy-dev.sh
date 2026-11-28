#!/usr/bin/env bash
# Деплой ТЕКУЩЕЙ локальной папки на тестовый сайт (dev.b2btech.kz), в ОТДЕЛЬНУЮ
# папку на сервере — боевой сайт (/home/ubuntu/sigma-shop) этот скрипт не трогает.
# Локальная папка остаётся одна и та же что для прод, что для dev — разница
# только в том, куда льётся rsync и какой pm2-процесс потом перезапускается.
#
# Запуск:  bash deploy/deploy-dev.sh
set -euo pipefail

SERVER="ubuntu@185.146.1.112"
REMOTE_DIR="/home/ubuntu/sigma-shop-dev/"
LOCAL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/"

echo "==> Копирую файлы на $SERVER:$REMOTE_DIR"
rsync -avz -e "ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password" \
  --exclude node_modules --exclude .git --exclude 'sigma.db*' \
  --exclude '*.bak-preimport' --exclude deploy-bundle \
  "$LOCAL_DIR" "$SERVER:$REMOTE_DIR"

echo "==> Ставлю зависимости и перезапускаю sigma-shop-dev на сервере"
# --update-env ОБЯЗАТЕЛЕН: без него "pm2 restart" продолжает использовать то
# окружение (порт и т.д.), с которым процесс запустили в первый раз, игнорируя
# правки в ecosystem.dev.config.js, пока его не удалить из pm2 насовсем.
ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password "$SERVER" \
  "cd $REMOTE_DIR && npm install --omit=dev && pm2 delete sigma-shop-dev 2>/dev/null; pm2 start deploy/ecosystem.dev.config.js --update-env && pm2 save"

echo "✅ Готово — https://dev.b2btech.kz"
