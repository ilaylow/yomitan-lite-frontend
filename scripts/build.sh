#!/bin/sh
set -eu

# Build without touching the live site unless explicitly publishing.
stage=dist/site
mkdir -p "$stage/dist"
esbuild src/app.js --bundle --outfile=dist/bundle.js
js="dist/bundle-$(sha256sum dist/bundle.js | cut -c1-20).js"
css="styles-$(sha256sum styles.css | cut -c1-20).css"
sed -e "s|dist/bundle\.js|$js|" -e "s|styles\.css|$css|" index.html > "$stage/index.html"

cp dist/bundle.js "$stage/$js"
cp styles.css "$stage/$css"
cp public/* "$stage/"
if [ "${1:-}" = "--publish" ]; then
    root=/var/www/yomitan
    # Keep previous releases accessible to cached pages. The legacy paths
    # still serve old bookmarks, local tools and the separate privacy page.
    sudo install -m 0644 dist/bundle.js "$root/$js"
    sudo install -m 0644 styles.css "$root/$css"
    sudo install -m 0644 styles.css public/* "$root/"
    sudo install -m 0644 dist/bundle.js "$root/dist/bundle.js"
    sudo install -m 0644 "$stage/index.html" "$root/.index-$$"
    sudo mv "$root/.index-$$" "$root/index.html"
fi
