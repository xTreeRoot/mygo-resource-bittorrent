#!/usr/bin/env python3
"""只打包公开插件代码与许可证，生成三端通用 ZIP。"""
from pathlib import Path
import hashlib
import json
import re
import zipfile

root = Path(__file__).resolve().parent.parent
output = root/'dist'
output.mkdir(exist_ok=True)
path = output/'plugin-universal.zip'
files = [root/'plugin.json', root/'index.js', root/'LICENSE', root/'NOTICE', root/'README.md', *sorted((root/'src').glob('*.js'))]
with zipfile.ZipFile(path, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for file in files:
        if file.name == 'index.js' and file.parent == root:
            modules = [root/'src/magnet.js', root/'src/media.js', root/'src/providers.js', root/'src/store.js', root/'src/library.js', root/'index.js']
            bundled = '\n'.join(re.sub(r'^import .+?;\n', '', module.read_text(), flags=re.MULTILINE) for module in modules)
            archive.writestr('index.js', bundled)
        else: archive.write(file, file.relative_to(root))
with zipfile.ZipFile(path) as archive:
    assert archive.testzip() is None
    assert json.loads(archive.read('plugin.json'))['main'] in archive.namelist()
(output/'SHA256SUMS').write_text(hashlib.sha256(path.read_bytes()).hexdigest()+'  '+path.name+'\n')
print(path)
