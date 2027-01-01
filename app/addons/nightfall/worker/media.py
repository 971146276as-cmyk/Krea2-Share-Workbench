"""Local media reader. Only the `thumb` job writes, always into the app cache.

JSONL keeps FFmpeg's libraries and Pillow warm across thousands of files.
"""
import json
import os
import re
import struct
import sys
import zlib
from pathlib import Path
from xml.etree import ElementTree as ET

try:
    import av
except ImportError:
    av = None
from PIL import Image, ImageOps
from graph import extract

LIMIT = 16 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 95_000_000
if av is not None:
    av.logging.set_level(av.logging.ERROR)


def decode(value):
    if isinstance(value, str):
        return value.strip('\x00\ufeff ')
    if not isinstance(value, bytes):
        return ''
    if value[:8] in (b'ASCII\0\0\0', b'UNICODE\0', b'JIS\0\0\0\0\0', b'\0'*8):
        value = value[8:]
    if value.startswith((b'\xfe\xff', b'\xff\xfe')):
        return value.decode('utf-16', 'replace').strip('\0 ')
    if b'\0' in value[:24].strip(b'\0') or value[:1] == b'\0':
        order = 'utf-16-be' if value[:1] == b'\0' else 'utf-16-le'
        return value.decode(order, 'replace').strip('\0 ')
    try:
        return value.decode('utf-8-sig').strip('\0 ')
    except UnicodeDecodeError:
        return value.decode('latin1').strip('\0 ')


def inflate(data):
    z = zlib.decompressobj()
    data = z.decompress(data, LIMIT)
    if not z.eof:
        raise ValueError('invalid compressed metadata')
    return data


def png_info(path):
    # Seek over image data, including when iTXt follows IDAT. No image decompression.
    tags, w, h, remaining = {}, 0, 0, LIMIT*2
    with open(path, 'rb') as f:
        if f.read(8) != b'\x89PNG\r\n\x1a\n':
            raise ValueError('PNG header')
        for _ in range(65536):
            head = f.read(8)
            if len(head) < 8:
                break
            n, kind = struct.unpack('>I4s', head)
            if kind == b'IEND':
                break
            if kind not in (b'IHDR', b'tEXt', b'iTXt', b'zTXt') or n > min(remaining, LIMIT):
                f.seek(n+4, 1)
                continue
            raw = f.read(n)
            f.seek(4, 1)
            if kind == b'IHDR':
                w, h = struct.unpack('>II', raw[:8])
                continue
            try:
                key, val = raw.split(b'\0', 1)
                if kind == b'iTXt':
                    compressed = val[0]
                    val = val[2:].split(b'\0', 2)[2]
                    if compressed:
                        val = inflate(val)
                elif kind == b'zTXt':
                    val = inflate(val[1:])
                remaining -= len(val)
                tags[decode(key).lower()] = decode(val)
            except (ValueError, IndexError, zlib.error):
                continue
    if not w or not h:
        raise ValueError('PNG dimensions')
    return w, h, tags


def image_info(path):
    if str(path).lower().endswith('.png'):
        return png_info(path)
    with Image.open(path) as im:
        w, h = im.size
        tags = {str(k).lower(): decode(v) for k, v in im.info.items()
                if isinstance(v, (str, bytes)) and len(v) <= LIMIT and k not in ('icc_profile', 'exif', 'xmp')}
        exif = im.getexif()
        if exif.get(274) in (5, 6, 7, 8):
            w, h = h, w
        for d in [exif, exif.get_ifd(34665) if 34665 in exif else {}]:
            for tag, name in [(270, 'description'), (37510, 'usercomment'), (40091, 'title'),
                              (40092, 'comment'), (40095, 'subject'), (271, 'make'), (272, 'model')]:
                value = decode(d.get(tag))
                if not value:
                    continue
                if tag in (271, 272) and not re.match(r'^(prompt|workflow)\s*[:=]', value, re.I):
                    continue
                # ComfyUI SaveAnimatedWEBP uses EXIF Model/Make with a prompt: prefix.
                prefix = re.match(r'^(prompt|workflow|parameters)\s*[:=]\s*', value, re.I)
                if prefix:
                    tags[prefix.group(1).lower()] = value[prefix.end():]
                else:
                    tags[name] = value
                    if tag == 37510:
                        tags.setdefault('comment', value)
        xmp = im.info.get('xmp', exif.get(700, b''))
        if xmp and len(xmp) < LIMIT:
            try:
                xml = ET.fromstring(xmp)
                for el in xml.iter():
                    values = list(el.attrib.items()) + [(el.tag, el.text or '')]
                    for key, val in values:
                        name = key.split('}')[-1].lower()
                        if val.strip() and name in ('prompt', 'workflow', 'parameters', 'description', 'usercomment', 'li'):
                            tags.setdefault('description' if name == 'li' else name, val.strip())
            except (ValueError, ET.ParseError):
                pass
        return w, h, tags


def video_stream(container):
    stream = next((s for s in container.streams.video if not (int(s.disposition) & 1024)), None)
    if stream is None:
        raise ValueError('no video')
    stream.thread_count = 2
    return stream


def video_info(path):
    if av is None:
        raise ValueError('PyAV not installed')
    with av.open(str(path), mode='r', options={'protocol_whitelist': 'file'}) as container:
        stream = video_stream(container)
        w, h = stream.width, stream.height
        tags = {str(k).lower(): v for meta in (stream.metadata, container.metadata) for k, v in meta.items() if len(v) <= LIMIT}
        if int(float(tags.get('rotate', 0))) % 180:
            w, h = h, w
        seconds = (float(stream.duration * stream.time_base) if stream.duration is not None and stream.time_base
                   else (container.duration or 0) / av.time_base)
        return w, h, round(max(0, seconds), 3), tags, stream.codec_context.name, round(float(stream.average_rate or 0), 3)


def inspect(job):
    path = job['path']
    if job['kind'] == 'video':
        w, h, duration, tags, codec, fps = video_info(path)
    else:
        w, h, tags = image_info(path)
        duration, codec, fps = 0, '', 0
    try:
        meta = extract(tags, str(path))
    except Exception:
        meta = {'family': '其他', 'parseError': True}
    return {'width': w, 'height': h, 'duration': duration, 'codec': codec, 'fps': fps, 'meta': meta}


def poster(path):
    with av.open(str(path), mode='r', options={'protocol_whitelist': 'file'}) as container:
        stream = video_stream(container)
        # Seek to a keyframe around the middle. Fall back to the opening frame.
        span = stream.duration or (int(container.duration / av.time_base / stream.time_base)
                                   if container.duration and stream.time_base else 0)
        for fraction in (.5, 0):
            target = int(span * fraction) + (stream.start_time or 0)
            try:
                if span or not fraction:
                    container.seek(target, stream=stream, backward=True)
                chosen = None
                for i, frame in enumerate(container.decode(stream)):
                    chosen = frame
                    if not fraction or i >= 72 or frame.pts is None or frame.pts >= target:
                        break
                if chosen is not None:
                    scale = min(1, 640/chosen.width, 900/chosen.height)
                    im = chosen.to_image(width=max(1, round(chosen.width*scale)), height=max(1, round(chosen.height*scale)))
                    rotation = getattr(chosen, 'rotation', 0)
                    return im.rotate(rotation, expand=True) if rotation else im
            except (av.FFmpegError, ValueError):
                continue
    raise ValueError('empty video')


def thumbnail(job, cache):
    name = job['key']
    if not re.fullmatch('[a-f0-9]{32}', name):
        raise ValueError('cache key')
    target = cache / (name + '.webp')
    if target.is_symlink():
        raise ValueError('invalid thumbnail target')
    if target.is_file() and target.stat().st_size:
        return {'cached': True}
    if job['kind'] == 'video':
        im = poster(job['path'])
    else:
        with Image.open(job['path']) as source:
            source.draft('RGB', (640, 640))
            source.thumbnail((640, 900), Image.Resampling.LANCZOS, reducing_gap=2.0)
            im = ImageOps.exif_transpose(source)
    # The unique intermediate remains in the private cache; no writes next to sources.
    tmp = cache / (name + f'.{os.getpid()}.part')
    created = False
    try:
        with tmp.open('xb') as out:
            created = True
            im.save(out, format='WEBP', quality=82, method=2)
        os.replace(tmp, target)
    finally:
        if created and not tmp.is_symlink() and tmp.is_file():
            tmp.unlink()
    return {'cached': True}


def main():
    raw_cache = Path(sys.argv[1]).absolute()
    cache = raw_cache.resolve()
    marker = cache.parent / '.nightfall-share-state'
    if cache != raw_cache or cache.name != 'thumbs' or not cache.is_dir() or marker.is_symlink() or not marker.is_file() or marker.read_text(encoding='utf-8').strip() != 'nightfall-share-v1':
        raise ValueError('cache must belong to a separate marked share edition state directory')
    for raw in sys.stdin.buffer:
        try:
            job = json.loads(raw)
            answer = thumbnail(job, cache) if job['op'] == 'thumb' else inspect(job)
            result = json.dumps(answer, ensure_ascii=True, separators=(',', ':'), allow_nan=False)
        except Exception as exc:
            result = json.dumps({'error': type(exc).__name__})
        print(result, flush=True)


if __name__ == '__main__':
    main()
