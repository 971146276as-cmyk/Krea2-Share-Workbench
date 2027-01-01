"""Read ComfyUI and A1111 generation metadata without executing the workflow."""

import json
import math
import re
from collections import deque
from dataclasses import dataclass


_SETTINGS = {
    'seed': ('seed', 'noiseseed', 'randomseed', 'seedvalue'),
    'steps': ('steps', 'numinferencesteps', 'samplingsteps', 'numsteps', 'totalsteps'),
    'cfg': ('cfg', 'cfgscale', 'guidancescale', 'guidance'),
    'sampler': ('samplername', 'sampler', 'sampleralgorithm'),
    'scheduler': ('scheduler', 'schedulername', 'scheduletype', 'schedule'),
}
_MODEL = ('ckptname', 'unetname', 'diffusionmodelname', 'diffusionmodel', 'ditname',
          'modelname', 'basemodel', 'modelpath', 'checkpoint', 'ckpt', 'unet', 'dit', 'model')
_POS = ('positive', 'positiveprompt', 'promptpositive', 'positivetext', 'positivetextprompt',
        'posprompt', 'pos', 'prompt', 'prompttext', 'textprompt', 'positivecond', '正向提示词')
_NEG = ('negative', 'negativeprompt', 'promptnegative', 'negativetext', 'negativetextprompt',
        'negprompt', 'neg', 'uncond', 'negativecond', '负向提示词', '反向提示词')
_TEXT = ('text', 'string', 'value', 'textg', 'textl', 'clipl', 't5xxl', 'input', 'content')
_NEG_TITLE = re.compile(r'negative|\b(?:neg|anti)\b|反向|负向|负面|反面', re.I)
_NOT_BASE = re.compile(r'cliploader|textencoder|vaeloader|upscale|controlnet|ipadapter|lora|loadclip|loadvae')
_FAMILIES = (
    ('MiniMax H3', r'mini[\s_.-]*max[\s_.-]*h3|selflifth3|(?<![a-z0-9])h3(?![0-9])'),
    ('Krea2', r'krea[\s_.-]*2'),
    ('MOSS', r'(?<![a-z])moss'),
    ('Anima', r'(?<![a-z])anima(?!tion|ted|l|gine|tor|te\b)'),
    ('Qwen', r'qwen'),
)


def _family(*sources):
    for source in sources:
        for part in reversed(re.split(r'[/\\]', source)):
            for family, pattern in _FAMILIES:
                if re.search(pattern, part, re.I):
                    return family
    return '其他'


def _text(value):
    if isinstance(value, str):
        # Some decoders leave lone surrogates, which fail UTF-8 export.
        return re.sub('[\ud800-\udfff]', '\ufffd', value)
    if isinstance(value, (bytes, bytearray)):
        data = bytes(value)
        if data.startswith(b'UNICODE\0'):
            data = data[8:]
            codec = 'utf-16' if data.startswith((b'\xfe\xff', b'\xff\xfe')) else (
                'utf-16-le' if data[1::2].count(0) > data[::2].count(0) else 'utf-16-be')
            return data.decode(codec, 'replace').strip('\0')
        return data.removeprefix(b'ASCII\0\0\0').decode('utf-8-sig', 'replace').strip('\0')
    return ''


def _key(value):
    return re.sub(r'[\W_]', '', _text(value).casefold())


def _inputs(values):
    return {_key(k): v for k, v in values.items()} if isinstance(values, dict) else {}


def _get(values, keys):
    return next((values[k] for k in keys if k in values and values[k] is not None and values[k] != ''), None)


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        if isinstance(value, int):
            return value if value.bit_length() <= 1023 else None
        if isinstance(value, str) and re.fullmatch(r'[+-]?\d+', value.strip()):
            return int(value) if len(value) < 310 else None
        number = float(value)
        return number if math.isfinite(number) else None
    except (ValueError, OverflowError):
        return None


def _setting(field, value):
    if field == 'seed':
        if isinstance(value, str) and re.fullmatch(r'[+-]?\d+', value.strip()):
            return value.strip()
        number = _number(value)
        return str(int(number)) if number is not None and int(number) == number else ''
    if field in ('steps', 'cfg'):
        number = _number(value)
        return '' if number is None else number
    return _text(value).strip()


def _decode(value):
    """Unwrap encoded objects without interpreting prompt strings as Python literals."""
    for _ in range(5):
        if not isinstance(value, (str, bytes, bytearray)):
            break
        value = _text(value).strip('\0\ufeff \t\r\n')
        value = re.sub(r'^(?:ASCII\x00{3}|UNICODE\x00|(?:prompt|workflow|parameters)\s*[:=]\s*)', '', value, flags=re.I)
        if not value.startswith(('{', '[', '"')):
            break
        try:
            decoded = json.loads(value)
        except (ValueError, RecursionError, OverflowError):
            break
        if isinstance(decoded, str) and not decoded.lstrip().startswith(('{', '[', '"')):
            break
        value = decoded
    return value


def _lora(name, weight=None, clip=None):
    name = _text(name).strip()
    if not name or name.casefold() in ('none', 'disabled', 'off', 'null', '无'):
        return None
    item = {'name': name, 'weight': _number(weight)}
    if _number(clip) is not None:
        item['clip'] = _number(clip)
    return item


def _parameters(text):
    """Read A1111's last settings line, keeping all preceding prompt lines intact."""
    lines = list(re.finditer(r'(?im)^[ \t]*steps[ \t]*:[ \t]*(?=\d)', text))
    if not lines:
        return {}
    start = lines[-1].start()
    prompt = re.split(r'(?im)^[ \t]*negative prompt[ \t]*:[ \t]*', text[:start], maxsplit=1)
    result = {'positive': prompt[0].strip(), 'negative': prompt[1].strip() if len(prompt) > 1 else ''}
    fields = {_key(key): val.strip().strip('"') for key, val in re.findall(
        r'(?:^|,\s*)([\w .-]+):\s*("(?:[^"\\]|\\.)*"|[^,\r\n]*)', text[start:].strip())}
    for key, aliases in _SETTINGS.items():
        result[key] = _setting(key, _get(fields, aliases))
    result['model'] = _text(_get(fields, _MODEL))
    return result


def _inline_loras(prompt):
    for tag in re.finditer(r'<(?:lora|lyco):([^<>\r\n]+)>', prompt, re.I):
        yield _lora(*tag[1].split(':')[:3])


@dataclass
class _Node:
    kind: str
    title: str
    inputs: dict


def _api_nodes(data):
    nodes = {}
    for key, node in data.items():
        if not isinstance(node, dict) or not _text(node.get('class_type')):
            continue
        kind = _key(node['class_type'])
        inputs = _inputs(node.get('inputs'))
        if kind == 'k2editorialbuilder' and node.get('k2ed_prompt'):
            inputs['k2edprompt'] = node['k2ed_prompt']
        nodes[str(key)] = _Node(kind, _text(_inputs(node.get('_meta')).get('title')), inputs)
    return nodes


# Older editor exports omit widget names. These are serialized widget orders.
_WIDGETS = {
    'ksampler': 'seed control steps cfg sampler_name scheduler denoise',
    'ksampleradvanced': 'add_noise noise_seed control steps cfg sampler_name scheduler start_at_step end_at_step',
    'samplercustom': 'add_noise noise_seed control cfg',
    'randomnoise': 'noise_seed control', 'basicscheduler': 'scheduler steps denoise',
    'ksamplerselect': 'sampler_name', 'cfgguider': 'cfg', 'fluxguidance': 'guidance',
    'cliptextencodesdxl': 'width height crop_w crop_h target_width target_height text_g text_l',
    'cliptextencodeflux': 'clip_l t5xxl guidance', 'comfyswitchnode': 'switch',
    'loraloader': 'lora_name strength_model strength_clip',
    'loraloadermodelonly': 'lora_name strength_model',
    'primitivenode': 'value', 'saveimage': 'filename_prefix',
}


def _editor_nodes(data):
    links = {}
    raw_links = data.get('links')
    for link in raw_links if isinstance(raw_links, list) else ():
        if isinstance(link, (list, tuple)) and len(link) >= 3:
            links[str(link[0])] = [str(link[1]), link[2]]
        elif isinstance(link, dict) and 'origin_id' in link:
            links[str(link.get('id'))] = [str(link['origin_id']), link.get('origin_slot', 0)]
    nodes = {}
    for node in data['nodes']:
        if not isinstance(node, dict) or 'id' not in node or node.get('mode') == 2:
            continue
        kind = _key(node.get('type'))
        widgets = node.get('widgets_values')
        values = _inputs(widgets)
        sockets = node.get('inputs')
        sockets = [p for p in sockets if isinstance(p, dict)] if isinstance(sockets, list) else []
        if isinstance(widgets, list):
            names = [_key(p.get('name')) for p in sockets if p.get('widget') is not None]
            schema = _WIDGETS.get(kind, '')
            if not schema and ('textencode' in kind or 'string' in kind or 'prompt' in kind):
                schema = 'text'
            if not schema and 'load' in kind and not _NOT_BASE.search(kind) and re.search(r'ckpt|checkpoint|unet|model|dit', kind):
                schema = 'model_name'
            if not names or ('control' in schema and len(names) < len(widgets)):
                names = [_key(v) for v in schema.split()]
            if 'control' in names and len(widgets) > names.index('control'):
                if _key(widgets[names.index('control')]) not in ('fixed', 'randomize', 'increment', 'decrement'):
                    names.remove('control')
            values.update(zip(names, widgets))
            if 'lora' in kind:
                values.update({f'lora{i}': v for i, v in enumerate(widgets) if isinstance(v, dict) and 'lora' in v})
        wired = {_key(p.get('name')) or f'input{i}': links[str(p['link'])]
                 for i, p in enumerate(sockets) if p.get('link') is not None and str(p['link']) in links}
        if node.get('mode') == 4:  # Bypassed nodes contribute only their incoming connections.
            kind, values = 'reroute', {}
        values.update(wired)
        nodes[str(node['id'])] = _Node(kind, _text(node.get('title')), values)
    return nodes


def _metadata(tags):
    """Find API graphs, editor graphs and flat metadata inside ffmpeg/EXIF wrappers."""
    api, editor, flat = [], [], {}
    queue = deque([('', tags, 0)])
    seen = {}
    while queue:
        key, obj, depth = queue.popleft()
        if depth > 16 or id(obj) in seen:
            continue
        obj = _decode(obj)
        if isinstance(obj, (dict, list, tuple)):
            seen[id(obj)] = obj
        if isinstance(obj, dict):
            nodes = _api_nodes(obj)
            if nodes:
                api.append(nodes)
                continue
            if isinstance(obj.get('nodes'), list):
                editor.append(_editor_nodes(obj))
                continue
            fields = _inputs(obj)
            for field, aliases in {**_SETTINGS, 'model': _MODEL, 'positive': _POS, 'negative': _NEG}.items():
                value = _get(fields, aliases)
                if field == 'positive' and 'prompt' in fields and value is fields['prompt']:
                    continue  # Possibly a graph or nested JSON.
                param = _setting(field, value)
                if param != '':
                    flat.setdefault(field, param)
            for name, value in obj.items():
                if isinstance(value, (dict, list, tuple, str, bytes, bytearray)):
                    queue.append((_key(name), value, depth + 1))
        elif isinstance(obj, (list, tuple)):
            queue.extend((key, v, depth + 1) for v in obj)
        elif isinstance(obj, str):
            params = _parameters(obj)
            if params:
                flat.update({k: v for k, v in params.items() if v != ''})
            elif key in ('prompt', 'parameters', 'k2edprompt') and not obj.startswith(('{', '"{', '[{')):
                flat.setdefault('positive', obj)
    return api, editor, flat


def _is_sampler(node):
    kind, data = node.kind, node.inputs
    if 'scheduler' in kind or 'samplerselect' in kind:
        return False
    if 'sampler' in kind:
        return True
    return (any(k in data for k in _SETTINGS['seed'] + _SETTINGS['steps']) and
            any(k in data for k in _POS + _NEG + ('model', 'guider', 'conditioning', 'textembeds')))


def _disabled(value):
    return value is False or value == 0 or _key(value) in ('false', 'off', 'no', 'disabled', '0')


class _Graph:
    def __init__(self, nodes, editor=False):
        self.nodes = nodes
        self.editor = editor
        # Filter known switches once, so every kind of traversal sees the same graph.
        for node in nodes.values():
            if 'switch' in node.kind:
                data = node.inputs
                flag = self.literal(_get(data, ('switch', 'condition', 'boolean', 'select')))
                if _disabled(flag):
                    value = _get(data, ('onfalse', 'false', 'iffalse', 'inputfalse'))
                elif flag is True or flag == 1 or _key(flag) in ('true', 'on', '1'):
                    value = _get(data, ('ontrue', 'true', 'iftrue', 'inputtrue'))
                else:
                    continue
                if value is not None:
                    node.inputs = {'input': value}

    def ref(self, value):
        if (isinstance(value, (tuple, list)) and len(value) == 2
                and isinstance(value[0], (str, int)) and isinstance(value[1], (int, str))
                and str(value[0]) in self.nodes):
            return str(value[0])
        return None

    def walk(self, roots, stop_at_samplers=False):
        """Visit upstream nodes once, nearest first, even when the graph contains cycles."""
        queue, seen = deque(roots), set()
        while queue:
            key = queue.popleft()
            if key in seen or key not in self.nodes:
                continue
            seen.add(key)
            node = self.nodes[key]
            if stop_at_samplers and _is_sampler(node):
                continue
            yield key
            queue.extend(ref for v in node.inputs.values() if (ref := self.ref(v)))

    def active(self, filename):
        samplers = {k for k, node in self.nodes.items() if _is_sampler(node)}
        if not samplers:
            return list(self.nodes), []
        if self.editor and not any(self.ref(v) for n in self.nodes.values() for v in n.inputs.values()):
            # Widget-only editor exports have no way to identify an active branch.
            return list(self.nodes), []
        outputs = [k for k, n in self.nodes.items() if re.search(r'save|videocombine|previewimage', n.kind)]
        basename = re.split(r'[/\\]', filename)[-1].casefold()

        def priority(key):
            n = self.nodes[key]
            prefix = re.split(r'[/\\]', _text(n.inputs.get('filenameprefix')))[-1].casefold()
            return bool(prefix and basename.startswith(prefix)), 'preview' not in n.kind

        main = None
        for key in sorted(outputs, key=priority, reverse=True):
            main = next((k for k in self.walk([key]) if k in samplers), None)
            if main is not None:
                break
        if main is None:
            # A graph exported without SaveImage can still have a downstream-most sampler.
            upstream = {self.ref(v) for n in self.nodes.values() for v in n.inputs.values()}
            terminals = [k for k in self.nodes if k not in upstream]
            main = next((k for k in self.walk(terminals) if k in samplers), None)
        if main is None:
            main = next(k for k in self.nodes if k in samplers)
        chain = list(self.walk([main]))
        return chain, [k for k in chain if k in samplers]

    def literal(self, value, aliases=()):
        """Resolve primitive widgets, reroutes and dedicated parameter nodes."""
        seen = set()
        while (key := self.ref(value)) is not None:
            if key in seen:
                return None
            seen.add(key)
            node = self.nodes[key]
            inputs = node.inputs
            if node.kind == 'xbimageparamsmaster':
                # Output slots vary by node version. The destination socket gives its type.
                extra = ('strengthint',) if set(aliases) & set(_SETTINGS['steps'] + _SETTINGS['seed']) else ('strengthfloat',)
                aliases = aliases + extra
            value = _get(inputs, aliases + ('value', 'input', 'number', 'string', 'text', 'int', 'float'))
            if value is None and len(inputs) == 1:
                value = next(iter(inputs.values()))
        return value

    def prompts(self, root, negative):
        """Trace polarity-specific conditioning sockets through shared two-output nodes."""
        todo, seen, texts = [root], set(), {}
        while todo:
            value = todo.pop()
            key = self.ref(value)
            if key is None:
                text = _text(value)
                if text.strip():
                    texts[text] = None
                continue
            if key in seen:
                continue
            node = self.nodes[key]
            if node.kind == 'k2editorialbuilder' and str(value[1]) != '0':
                continue  # The other outputs are a report and metadata.
            seen.add(key)
            if 'zeroout' in node.kind or node.kind == 'loraloaderloramanager':
                # The loader's text widget stores LoRA tags, not its trigger word output.
                continue
            data = node.inputs
            if node.kind == 'k2editorialbuilder':
                # Prefer the rendered prompt to the editable override.
                for field in ('k2ed提示词', 'k2edprompt', '覆盖提示词'):
                    candidate = data.get(field)
                    if _text(candidate).strip() or self.ref(candidate):
                        todo.append(candidate)
                        break
                continue
            choices = _NEG if negative else _POS
            branch = [data[k] for k in choices if k in data]
            # MiniMax reference nodes emit two conditionings from a single positive prompt.
            if negative and not branch and 'h3' in node.kind and 'prompt' in data:
                continue
            if not branch:
                branch = [v for k, v in data.items() if k in _TEXT + ('prompt', 'conditioning', 'cond')
                          or re.fullmatch(r'(text|prompt|string|input|conditioning|cond)(\d+|to|from|[a-z])', k)]
            if not branch and not any(k in data for k in _NEG + _POS):
                branch = [v for k, v in data.items() if self.ref(v) and k not in ('clip', 'model', 'vae', 'image')]
            todo.extend(reversed(branch))
        return list(texts)

    def loras(self, node):
        data = node.inputs
        if _disabled(_get(data, ('enabled', 'on', 'active'))) or data.get('bypass') is True:
            return
        if node.kind == 'loraloaderloramanager':
            entries = data.get('loras')
            if isinstance(entries, dict):
                entries = entries.get('__value__')
            if isinstance(entries, list):
                for entry in entries:
                    options = _inputs(entry)
                    if not options.get('active') or _disabled(options['active']):
                        continue
                    strength = options.get('strength')
                    yield _lora(options.get('name'), strength, options.get('clipstrength', strength))
            else:
                yield from _inline_loras(_text(data.get('text')))
            return
        for key, value in data.items():
            match = re.fullmatch(r'(?:lora(?:name|file|path)?|lycorisname)(\d*)', key)
            if not match:
                continue
            suffix = match[1]
            if isinstance(value, dict):  # rgthree Power Lora Loader
                options = _inputs(value)
                if not _disabled(_get(options, ('on', 'enabled', 'active'))):
                    yield _lora(_get(options, ('lora', 'loraname', 'name')),
                                _get(options, ('strength', 'weight', 'strengthmodel')),
                                _get(options, ('strengthtwo', 'clip', 'strengthclip')))
                continue
            if key == 'lora' and self.ref(value) and 'lora' not in node.kind:
                continue

            def option(*keys):
                names = tuple(k + suffix for k in keys)
                return self.literal(_get(data, names), names)

            if _disabled(option('switch', 'enabled', 'on', 'loraswitch')):
                continue
            yield _lora(self.literal(value, ('loraname', 'lora')),
                        option('strengthmodel', 'modelstrength', 'lorastrength', 'loraweight', 'strength', 'weight'),
                        option('strengthclip', 'clipstrength', 'strengthtwo'))

    def settings(self, order, stages):
        result = {}
        for key in order:
            node = self.nodes[key]
            if stages and key not in stages and not re.search(r'guider|scheduler|samplerselect|randomnoise|paramsmaster', node.kind):
                continue
            for field, aliases in _SETTINGS.items():
                if field not in result:
                    param = _setting(field, self.literal(_get(node.inputs, aliases), aliases))
                    if param != '':
                        result[field] = param
        return result

    def model(self, order):
        # A LoRA may receive CLIP from a different checkpoint. Follow MODEL first.
        roots = (ref for key in order for name in _MODEL if (ref := self.ref(self.nodes[key].inputs.get(name))))
        key = next(roots, None)
        model_chain = {}
        while key is not None and key not in model_chain:
            model_chain[key] = None
            data = self.nodes[key].inputs
            key = self.ref(_get(data, _MODEL + ('input', 'model1', 'modela')))
        for key in dict.fromkeys([*model_chain, *order]):
            node = self.nodes[key]
            if _NOT_BASE.search(node.kind):
                continue
            for name in _MODEL:
                value = node.inputs.get(name)
                if name.endswith(('name', 'path')):
                    value = self.literal(value, (name,))
                model = _text(value).strip()
                if model:
                    return model
        return ''

    def extract(self, filename):
        active, stages = self.active(filename)
        # Resolve the final stage's guider, scheduler and noise before earlier samplers.
        if stages:
            roots = [self.ref(v) for v in self.nodes[stages[0]].inputs.values()]
            active = list(dict.fromkeys(stages[:1] + list(self.walk(roots, stop_at_samplers=True)) + active))
        result = self.settings(active, set(stages))
        model = self.model(active)
        if model:
            result['model'] = model
        texts, loras = {False: {}, True: {}}, {}
        for key in active:
            node = self.nodes[key]
            data = node.inputs
            for item in self.loras(node):
                if item:
                    loras[tuple(item.items())] = item
            if node.kind == 'loraloaderloramanager':
                continue
            if not stages and node.kind == 'k2editorialbuilder':
                for text in self.prompts([key, 0], False):
                    texts[False][text] = None
                continue
            if stages and key not in stages and 'guider' not in node.kind and 'paramsmaster' not in node.kind:
                continue
            neg_title = bool(_NEG_TITLE.search(node.title))
            for name, value in data.items():
                if name in _NEG:
                    negative = True
                elif name in _POS or name in ('conditioning', 'cond', 'text') or re.fullmatch(r'prompt\d+', name):
                    negative = neg_title and not stages and name in ('text', 'prompt')
                elif name in ('textembeds', 'textembeddings', 'prompts', 'embeds'):
                    for side in (False, True):
                        for text in self.prompts(value, side):
                            texts[side][text] = None
                    continue
                else:
                    continue
                result.setdefault('negative' if negative else 'positive', '')
                for text in self.prompts(value, negative):
                    texts[negative][text] = None
        if not texts[False] and not texts[True]:
            # Some custom nodes have opaque socket names. Keep this fallback on the active chain.
            for key in active:
                node = self.nodes[key]
                if 'textencode' in node.kind or 'prompt' in node.kind or any(k in node.inputs for k in _POS + _NEG):
                    sides = [bool(_NEG_TITLE.search(node.title))]
                    if any(k in node.inputs for k in _NEG) and not sides[0]:
                        sides.append(True)
                    for side in sides:
                        for text in self.prompts([key, 0], side):
                            texts[side][text] = None
        for side, name in ((False, 'positive'), (True, 'negative')):
            if texts[side]:
                result[name] = '\n'.join(texts[side])
        if loras or stages:
            result['loras'] = list(loras.values())
        hints = [self.nodes[k].kind for k in active if k in stages or 'minimaxh3' in self.nodes[k].kind
                 or ('load' in self.nodes[k].kind and not _NOT_BASE.search(self.nodes[k].kind))]
        result['family'] = _family(model, filename, *hints)
        return result


def extract(tags: dict, filename: str = '') -> dict:
    """Return a JSON-friendly record. API links outrank editor widgets and flat tags."""
    filename = _text(filename)
    result = dict.fromkeys(('model', 'positive', 'negative', *_SETTINGS), '')
    api, editor, flat = _metadata(tags)
    result.update(flat)
    for graphs, is_editor in ((editor, True), (api, False)):
        for nodes in reversed(graphs):
            if nodes:
                result.update(_Graph(nodes, editor=is_editor).extract(filename))
    if 'loras' not in result:
        result['loras'] = [item for item in _inline_loras(result['positive']) if item]
    family = _family(result['model'], filename)
    if family != '其他' or 'family' not in result:
        result['family'] = family
    return result
