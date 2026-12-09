#!/bin/sh
# Renders all mockups to PNG and optimises them. Runs inside
# mcr.microsoft.com/playwright:v1.65.2-noble with docs/design mounted at /d.
set -e
apt-get update -qq >/dev/null && apt-get install -y -qq pngquant >/dev/null
mkdir -p /tmp/r && cd /tmp/r && npm init -y >/dev/null && npm i -s playwright@1.65.2 >/dev/null
cp /d/render.mjs /tmp/r/render.mjs
node /tmp/r/render.mjs /d
for f in /d/*/shots/*.png; do
  pngquant --force --skip-if-larger --quality 70-95 --speed 1 --output "$f" "$f" || true
done
ls -la /d/*/shots/
