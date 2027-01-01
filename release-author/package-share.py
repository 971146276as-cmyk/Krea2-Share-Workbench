from pathlib import Path
from urllib.parse import unquote
import argparse, hashlib, json, re, zipfile

BASE=Path(__file__).resolve().parent.parent
APP=BASE/'app'
parser=argparse.ArgumentParser()
parser.add_argument('--output', required=True, type=Path)
parser.add_argument('--allow-release-channel', action='store_true')
args=parser.parse_args()
out=args.output.resolve()
out.parent.mkdir(parents=True,exist_ok=True)
if out.exists():raise SystemExit('Refusing to overwrite existing ZIP: '+str(out))

def read_json(p):return json.loads(p.read_text(encoding='utf-8-sig'))
cat=read_json(APP/'content/catalog.json')
release=read_json(APP/'release.json')
assert cat['version']==1 and cat['style']['id']=='krea2-custom-6bae603d' and len(cat['style']['loras'])==6
assert [x['name'] for x in cat['characters']]==['糖糖','麦麦','P酱']
assert {k:len(v) for k,v in cat['samples'].items()}=={'vertical':30,'horizontal':30}
assert len(cat['outfits'])==32
assert len(read_json(APP/'content/model-manifest.json')['models'])==9
channel=read_json(APP/'channel.json')['manifestUrl']
assert channel is None or (args.allow_release_channel and isinstance(channel,str) and channel.startswith('https://')), 'Preview ZIP must not point at a release host'
items=[cat['style'],*cat['characters'],*cat['samples']['vertical'],*cat['samples']['horizontal'],*cat['outfits']]
asset_names=set()
for item in items:
    thumb=item['thumbnail']
    assert thumb.startswith('/content/assets/')
    name=unquote(thumb[len('/content/assets/'):])
    p=Path(name)
    assert not p.is_absolute() and '..' not in p.parts and p.suffix.lower() in {'.webp','.png','.jpg','.jpeg'}
    assert (APP/'content/assets'/p).resolve().is_relative_to((APP/'content/assets').resolve())
    asset_names.add('app/content/assets/'+p.as_posix())
assert len(asset_names)==96
files=[
 '启动工作台.cmd','启动工作台.vbs','本机独立预览.cmd','停止工作台.cmd','安装桌面快捷方式.cmd','安装桌面快捷方式.vbs','安装模型依赖.cmd','安装可选夜幕.cmd','停用夜幕画廊.cmd','首次安装.cmd','安装指南.md','分享版说明.md',
 'app/package.json','app/channel.json','app/release.json','app/server.mjs',
 'app/lib/workflow.mjs','app/lib/local-state.mjs','app/lib/updater.mjs','app/lib/gallery.mjs','app/lib/recycler.mjs','app/lib/recycle-file.ps1',
 'app/public/index.html','app/public/studio.css','app/public/studio.js','app/public/app.ico',
 'app/scripts/launch.mjs','app/scripts/stop.mjs','app/scripts/install-gallery.mjs','app/scripts/check-models.mjs','app/scripts/setup-models.mjs','app/scripts/test-model-setup.mjs','app/scripts/test-backend.mjs','app/scripts/test-extensible.mjs',
 'app/content/catalog.json','app/content/workflow.json','app/content/workflow-amd.json','app/content/workflow-nvidia.json','app/content/model-manifest.json',
 'app/desktop/DesktopHost.cs','app/desktop/DesktopHost.manifest','app/desktop/KreaDesktop.exe.config','app/desktop/build.ps1','app/desktop/README.md','app/desktop/sdk.json','app/desktop/KreaDesktop.exe','app/desktop/Microsoft.Web.WebView2.Core.dll','app/desktop/Microsoft.Web.WebView2.WinForms.dll','app/desktop/WebView2Loader.dll','app/desktop/vendor/WebView2-SDK-LICENSE.txt','app/desktop/vendor/WebView2-SDK-NOTICE.txt',
 *['app/addons/nightfall/'+n for n in ['package-lock.json','package.json','public/app.css','public/app.js','public/cinema.js','public/icons.js','public/index.html','public/layout.js','public/mark.svg','README.md','requirements-optional.txt','server.mjs','src/config.js','src/jobs.js','src/launch.js','src/library.js','src/main.js','src/server.js','src/stop.js','test/share.test.mjs','worker/graph.py','worker/media.py']],
 'README.md','LICENSE','THIRD-PARTY-NOTICES.md','docs/安装与使用教程.html','docs/使用教程.md','docs/Skill安装说明.md','Install-Nodes.cmd','nodes/install-nodes.ps1','nodes/README.md',
 'skills/krea2-my1-prompt/SKILL.md','skills/krea2-my1-prompt/references/prompt-format.md','skills/krea2-my1-prompt/references/composition.md','skills/krea2-my1-prompt/references/recipe.md',
 *sorted(asset_names)
]
bad=[
 re.compile(r'(?i)C:[/\\]{1,2}Users[/\\]{1,2}97114'),
 re.compile(r'(?i)H:[/\\]{1,2}aiwork'),
 re.compile(r'-----BEGIN (?:RSA |EC |ENCRYPTED |OPENSSH )?PRIVATE KEY-----'),
 re.compile(r'(?i)\.gemini[/\\]|\.dsh[/\\]'),
 re.compile(r'(?i)(?:api[_-]?key|access[_-]?token|password|secret)\s*[:=]\s*["\'][A-Za-z0-9_-]{20,}["\']'),
 re.compile(r'971146276@qq\.com')
]
root_name='Krea2-Share-v'+release['version']
checks=[]
with zipfile.ZipFile(out,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=5,allowZip64=True) as z:
  for rel in files:
    f=(BASE/rel)
    assert f.resolve().is_relative_to(BASE.resolve()) and f.is_file() and not f.is_symlink(), rel
    data=f.read_bytes()
    if f.suffix.lower() in {'.json','.js','.mjs','.html','.css','.cmd','.md','.vbs','.ps1','.cs','.py','.svg','.txt','.manifest','.config'}:
        t=data.decode('utf-16' if data.startswith((b'\xff\xfe',b'\xfe\xff')) else 'utf-8-sig',errors='strict')
        if any(p.search(t) for p in bad):raise RuntimeError('Possible private value: '+rel)
    checks.append(hashlib.sha256(data).hexdigest()+'  '+rel)
    z.writestr(root_name+'/'+rel,data)
  z.writestr(root_name+'/SHA256SUMS.txt','\n'.join(checks)+'\n')
with zipfile.ZipFile(out) as z:
  assert z.testzip() is None
  member_names=z.namelist()
  assert len(member_names)==len(files)+1
  assert not any(any(t in n.lower() for t in ['author-private','node_modules','.sqlite','safetensors','preview-data','browser-profile','historystorage']) for n in member_names)
  for row in z.read(root_name+'/SHA256SUMS.txt').decode().splitlines():
      digest,name=row.split('  ',1)
      assert hashlib.sha256(z.read(root_name+'/'+name)).hexdigest()==digest
print(json.dumps({'output':str(out),'bytes':out.stat().st_size,'fileCount':len(member_names),'images':len(asset_names),'sha256':hashlib.sha256(out.read_bytes()).hexdigest()},ensure_ascii=False))
