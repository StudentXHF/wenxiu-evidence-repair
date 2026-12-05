"""Build a clean source snapshot and refuse incomplete final DEMO packages.

No browser profile, .local configuration, .venv or runs are copied. This tool
does not publish a repository and does not fabricate media/contribution links.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
from urllib.parse import urlsplit
from xml.etree import ElementTree
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
MATERIALS = ROOT.parent / '复赛材料'
DOCS = MATERIALS / 'DEMO-GT-StudentXHF-问修'
DIRECTORIES = ('src', 'public', 'fixtures', 'verification', 'reference', 'tests', 'agent', 'ecosystem', 'scripts', 'docs')
FILES = ('README.md', 'LICENSE', 'package.json', 'package-lock.json', '.gitignore', 'start-demo.ps1',
         'run-server.ps1', 'configure-model.ps1', 'start.ps1', 'restart.ps1')
EXCLUDED = {'__pycache__', '.local', '.venv', 'node_modules', '.git', 'runs', 'logs', 'browser'}


def source_files():
    for name in FILES:
        p = ROOT / name
        if p.is_file():
            yield p
    for name in DIRECTORIES:
        directory = ROOT / name
        if not directory.exists():
            continue
        for p in directory.rglob('*'):
            if p.is_symlink() or not p.is_file():
                continue
            rel = p.relative_to(ROOT)
            if any(part in EXCLUDED for part in rel.parts) or p.suffix in ('.pyc', '.log'):
                continue
            yield p


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--final', action='store_true')
    args = parser.parse_args()
    MATERIALS.mkdir(exist_ok=True)
    archive = MATERIALS / '问修_复赛源码发布候选.zip'
    manifest = []
    with ZipFile(archive, 'w', ZIP_DEFLATED) as z:
        for p in sorted(source_files()):
            data = p.read_bytes()
            name = p.relative_to(ROOT).as_posix()
            z.writestr('wenxiu/' + name, data)
            manifest.append({'file': name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
        z.writestr('wenxiu/SOURCE_MANIFEST.json', json.dumps(manifest, ensure_ascii=False, indent=2))
    missing = []
    for name in ['docs/architecture.md', 'docs/technical_solution.md', 'docs/deployment.md',
                 'ecosystem/ecosystem_report.md', 'README.md', 'demo/demo_video.mp4', 'presentation/defense.pptx']:
        if not (DOCS / name).is_file():
            missing.append(name)
    links_file = MATERIALS / '发布与验收.json'
    settings = json.loads(links_file.read_text(encoding='utf-8')) if links_file.exists() else {}
    repo = settings.get('repository_url', '')
    url = urlsplit(repo)
    repository_ready = (url.scheme == 'https' and url.hostname in ('github.com', 'atomgit.com')
                        and len([p for p in url.path.split('/') if p]) == 2 and not url.username
                        and not url.query and not url.fragment)
    readme = DOCS / 'README.md'
    repository_link_in_readme = bool(repository_ready and readme.is_file()
                                    and repo in readme.read_text(encoding='utf-8'))
    trials = []
    for run_id in settings.get('model_run_ids', []):
        if not isinstance(run_id, str) or not run_id or any(c not in '0123456789abcdefghijklmnopqrstuvwxyz-' for c in run_id):
            continue
        p = ROOT / 'runs' / run_id / 'result.json'
        if p.exists():
            r = json.loads(p.read_text(encoding='utf-8'))
            if r.get('mode') == 'model' and r.get('finalized') is True and r.get('startedAt', '') >= '2026-12-03':
                trials.append(r)
    # New trials must cover at least two core scenes and include actual accepted runs.
    model_ready = len({r.get('caseId') for r in trials if r.get('status') == 'passed' and r.get('acceptance', {}).get('passed') is True}) >= 2
    readiness = {'source_snapshot': archive.name, 'source_files': len(manifest),
                 'source_sha256': hashlib.sha256(archive.read_bytes()).hexdigest(),
                 'missing_material_files': missing, 'repository_url_present': repository_ready,
                 'repository_link_in_readme': repository_link_in_readme,
                 'new_model_trials_completed': model_ready, 'model_run_count': len(trials),
                 'contribution_links': settings.get('contribution_links', []),
                 'ready_to_submit': False,
                 'note': 'URL presence does not prove repository visibility or community acceptance; inspect links before submission.'}
    (MATERIALS / '材料就绪检查.json').write_text(json.dumps(readiness, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(readiness, ensure_ascii=False))
    if args.final:
        if missing or not repository_ready or not repository_link_in_readme or not model_ready:
            raise SystemExit('Final package refused: repository URL must appear in the delivered README; current model evidence and required media must exist.')
        video = DOCS / 'demo/demo_video.mp4'
        probe = subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(video)],
                               check=True, capture_output=True, text=True, encoding='utf-8')
        media = json.loads(probe.stdout)
        visual = next(x for x in media['streams'] if x['codec_type'] == 'video')
        if video.stat().st_size > 500_000_000 or float(media['format']['duration']) > 300 or visual['width'] < 1920 or visual['height'] < 1080:
            raise SystemExit('Final package refused: video does not meet the official requirements.')
        with ZipFile(DOCS / 'presentation/defense.pptx') as pz:
            ns = {'p': 'http://schemas.openxmlformats.org/presentationml/2006/main'}
            slides = ElementTree.fromstring(pz.read('ppt/presentation.xml')).find('p:sldIdLst', ns)
            if slides is None or not 10 <= len(slides) <= 25:
                raise SystemExit('Final package refused: expected 10..25 presentation slides.')
        final_path = MATERIALS / (DOCS.name + '.zip')
        with ZipFile(final_path, 'w', ZIP_DEFLATED) as z:
            for p in sorted(DOCS.rglob('*')):
                if p.is_file() and not p.is_symlink():
                    z.write(p, DOCS.name + '/' + p.relative_to(DOCS).as_posix())
        readiness['ready_to_submit'] = True
        readiness['final_archive'] = final_path.name
        (MATERIALS / '材料就绪检查.json').write_text(json.dumps(readiness, ensure_ascii=False, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
