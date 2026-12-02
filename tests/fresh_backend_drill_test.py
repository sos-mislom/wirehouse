import importlib.util
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('fresh_backend',Path(__file__).resolve().parents[1]/'infra/deploy/verify-fresh-backend.py')
drill=importlib.util.module_from_spec(spec);spec.loader.exec_module(drill)


class FreshBackendGuards(unittest.TestCase):
    run_id='a'*24

    def test_image_flags_and_paths_cannot_be_injected(self):
        for value in ['--privileged','image; rm','image\nother','image name','']:
            with self.assertRaises(ValueError):drill.image_reference(value)
        self.assertEqual(drill.image_reference('wirehouse-api:fresh-123'),'wirehouse-api:fresh-123')

    def test_production_and_other_run_resources_are_never_removed(self):
        for name in ['wirehouse-api-1','wh-fresh-'+self.run_id+'-unexpected','wh-fresh-'+('b'*24)+'-db','../db']:
            with patch.object(drill,'run') as command:
                with self.assertRaises(RuntimeError):drill.remove_owned_resource('container',name,self.run_id)
                command.assert_not_called()

    def test_matching_name_without_ownership_label_is_not_enough(self):
        name='wh-fresh-'+self.run_id+'-db'
        with patch.object(drill,'run',return_value=subprocess.CompletedProcess([],0,json.dumps({'Config':{'Labels':{}}}).encode(),b'')) as command:
            with self.assertRaises(RuntimeError):drill.remove_owned_resource('container',name,self.run_id)
            self.assertEqual(command.call_count,1)

    def test_daemon_error_does_not_claim_successful_cleanup(self):
        with patch.object(drill,'run',return_value=subprocess.CompletedProcess([],1,b'',b'Cannot connect to Docker daemon')):
            with self.assertRaises(RuntimeError):drill.remove_owned_resource('container','wh-fresh-'+self.run_id+'-api',self.run_id)

    def test_cleanup_removes_only_the_exact_labelled_resource(self):
        name='wh-fresh-'+self.run_id+'-db'
        inspected=subprocess.CompletedProcess([],0,json.dumps({'Config':{'Labels':{drill.LABEL:self.run_id}}}).encode(),b'')
        with patch.object(drill,'run',return_value=inspected) as command:
            drill.remove_owned_resource('container',name,self.run_id)
            self.assertEqual(command.call_args.args[0],['docker','container','rm','--force',name])

    def test_failed_command_does_not_disclose_captured_application_output(self):
        with patch.object(drill.subprocess,'run',return_value=subprocess.CompletedProcess([],1,b'private-token',b'private-password')):
            with self.assertRaises(RuntimeError) as error:drill.run(['docker','exec','example'],'public step')
            self.assertEqual(str(error.exception),'Fresh verification failed: public step')


if __name__=='__main__':unittest.main()
