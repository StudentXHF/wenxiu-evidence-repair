"""Final packaging must require the source URL inside the delivered README."""
import contextlib
import importlib.util
import io
import json
import locale
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

spec=importlib.util.spec_from_file_location('package_semifinal',Path(__file__).with_name('package_semifinal.py'))
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
REAL_RUN=module.subprocess.run

class FinalPackageTests(unittest.TestCase):
    def build(self,readme,*,utf8_probe=False):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)/'source';root.mkdir()
            materials=Path(directory)/'materials';materials.mkdir()
            docs=materials/'DEMO-team-project';docs.mkdir()
            for name in ['docs/architecture.md','docs/technical_solution.md','docs/deployment.md','ecosystem/ecosystem_report.md','demo/demo_video.mp4']:
                p=docs/name;p.parent.mkdir(exist_ok=True,parents=True);p.write_text('fixture',encoding='utf-8')
            (docs/'README.md').write_text(readme,encoding='utf-8')
            ppt=docs/'presentation/defense.pptx';ppt.parent.mkdir()
            with ZipFile(ppt,'w') as z:
                z.writestr('ppt/presentation.xml','<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst>'+('<p:sldId/>'*10)+'</p:sldIdLst></p:presentation>')
            for run_id,case in [('first','case-one'),('second','case-two')]:
                run=root/'runs'/run_id;run.mkdir(parents=True)
                (run/'result.json').write_text(json.dumps({'mode':'model','status':'passed','finalized':True,'startedAt':'2026-12-04','caseId':case,'acceptance':{'passed':True}}),encoding='utf-8')
            (materials/'发布与验收.json').write_text(json.dumps({'repository_url':'https://github.com/example/project','model_run_ids':['first','second']}),encoding='utf-8')
            probe=type('Probe',(),{'stdout':json.dumps({'streams':[{'codec_type':'video','width':1920,'height':1080}],'format':{'duration':'100'}})})()
            def probe_process(command,**kwargs):
                if not utf8_probe:return probe
                # Exercise actual subprocess pipe decoding, independently of the
                # caller's locale. The external FFprobe boundary emits UTF-8.
                payload=json.dumps({'streams':[{'codec_type':'video','width':1920,'height':1080}],'format':{'duration':'100','filename':'问修_演示.mp4'}},ensure_ascii=False).encode('utf-8')
                return REAL_RUN([sys.executable,'-c',f'import sys;sys.stdout.buffer.write({payload!r})'],**kwargs)
            with patch.object(module,'ROOT',root),patch.object(module,'MATERIALS',materials),patch.object(module,'DOCS',docs),patch.object(sys,'argv',['package_semifinal.py','--final']),patch.object(module.subprocess,'run',side_effect=probe_process),contextlib.redirect_stdout(io.StringIO()):
                module.main()
            archive=materials/'DEMO-team-project.zip'
            with ZipFile(archive) as z:
                return z.read('DEMO-team-project/README.md').decode('utf-8')

    def test_repo_only_in_external_settings_is_refused(self):
        with self.assertRaises(SystemExit):self.build('Source repository: pending publication.')

    def test_readme_repository_url_is_present_in_actual_final_archive(self):
        readme='Source: https://github.com/example/project'
        self.assertEqual(self.build(readme),readme)

    def test_utf8_probe_metadata_can_be_packaged_under_non_utf8_locale(self):
        readme='Source: https://github.com/example/project'
        with patch.object(locale,'getencoding',return_value='gbk'):
            try:actual=self.build(readme,utf8_probe=True)
            except Exception as error:self.fail('UTF-8 media metadata must not break final packaging: '+type(error).__name__)
        self.assertEqual(actual,readme)

if __name__=='__main__':unittest.main()
