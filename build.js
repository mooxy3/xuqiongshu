'use strict';
const fs = require('fs');
const path = require('path');
function copy(src, dest) {
  fs.mkdirSync(dest, {recursive: true});
  for (const entry of fs.readdirSync(src, {withFileTypes: true})) {
    const a = path.join(src, entry.name), b = path.join(dest, entry.name);
    if (entry.isDirectory()) copy(a,b); else if (entry.isFile()) fs.copyFileSync(a,b);
  }
}
copy('frontend-src', 'public');
console.log('Static frontend built to public/');
