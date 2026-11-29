"""Generate the original Home Agent app icon using only Python's standard library."""
from pathlib import Path
import struct
import zlib

size = 1024
pattern = [1, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 1]
rows = []
for y in range(size):
    row = bytearray([0])
    for x in range(size):
        dx, dy = max(208 - x, 0, x - 815), max(208 - y, 0, y - 815)
        inside = 22 <= x < 1002 and 22 <= y < 1002 and dx * dx + dy * dy <= 186 * 186
        color = (250, 246, 236, 255) if inside else (0, 0, 0, 0)
        for i, on in enumerate(pattern):
            left, top = 270 + i % 4 * 126, 270 + i // 4 * 126
            if on and left <= x < left + 112 and top <= y < top + 112:
                color = (237, 96, 46, 255)
                break
        row.extend(color)
    rows.append(bytes(row))

def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)

png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND', b'')
Path('assets').mkdir(exist_ok=True)
Path('assets/icon.png').write_bytes(png)
print('Wrote assets/icon.png (1024 × 1024).')
