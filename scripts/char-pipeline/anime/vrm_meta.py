import json
import struct
import sys


def read_glb_json(path):
    with open(path, 'rb') as f:
        magic, version, length = struct.unpack('<4sII', f.read(12))
        if magic != b'glTF':
            raise SystemExit(f'{path}: not a GLB')
        chunk_len, chunk_type = struct.unpack('<I4s', f.read(8))
        if chunk_type != b'JSON':
            raise SystemExit(f'{path}: first chunk is not JSON')
        return json.loads(f.read(chunk_len))


def summary(path):
    doc = read_glb_json(path)
    ext = doc.get('extensions', {})
    vrm = ext.get('VRM') or ext.get('VRMC_vrm') or {}
    meta = vrm.get('meta', {})
    meshes = []
    for m in doc.get('meshes', []):
        meshes.append({'name': m.get('name'), 'primitives': len(m.get('primitives', []))})
    mats = [m.get('name') for m in doc.get('materials', [])]
    return {
        'file': path,
        'extensionsUsed': doc.get('extensionsUsed'),
        'meta': meta,
        'meshes': meshes,
        'materials': mats,
        'images': [i.get('name') for i in doc.get('images', [])],
        'nodes': len(doc.get('nodes', [])),
        'skins': len(doc.get('skins', [])),
    }


if __name__ == '__main__':
    for p in sys.argv[1:]:
        print(json.dumps(summary(p), indent=1, ensure_ascii=False))
