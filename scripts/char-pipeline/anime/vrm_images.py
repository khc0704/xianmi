import json
import os
import struct
import sys


def main(path, out_dir):
    with open(path, 'rb') as f:
        data = f.read()
    _, _, length = struct.unpack_from('<4sII', data, 0)
    off = 12
    doc = None
    binary = None
    while off < length:
        clen, ctype = struct.unpack_from('<I4s', data, off)
        chunk = data[off + 8: off + 8 + clen]
        if ctype == b'JSON':
            doc = json.loads(chunk)
        elif ctype == b'BIN\x00':
            binary = chunk
        off += 8 + clen
    os.makedirs(out_dir, exist_ok=True)
    for i, img in enumerate(doc.get('images', [])):
        view = doc['bufferViews'][img['bufferView']]
        start = view.get('byteOffset', 0)
        blob = binary[start: start + view['byteLength']]
        ext = 'png' if img.get('mimeType') == 'image/png' else 'jpg'
        name = ''.join(c if c.isalnum() or c in '_-' else '_' for c in img.get('name', f'img{i}'))
        with open(os.path.join(out_dir, f'{i:02d}_{name}.{ext}'), 'wb') as g:
            g.write(blob)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
