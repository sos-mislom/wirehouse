import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

test('Fresh deployment refuses foreign cleanup, invalid images and disclosure of command output',async()=>{
 const {stdout,stderr}=await promisify(execFile)(process.env.PYTHON||(process.platform==='win32'?'python':'python3'),['tests/fresh_backend_drill_test.py'],{timeout:30000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.match(stdout+stderr,/Ran 6 tests/);assert.match(stdout+stderr,/\bOK\b/);
});
