import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);

test('Installed builder filters preserve inclusion, exclusions, dotfiles and partial directories',()=>{
 const {FileMatcher}=require('app-builder-lib/out/fileMatcher.js');
 const {createFilter}=require('app-builder-lib/out/util/filter.js');
 const root=path.resolve('fixture-package');
 const matcher=new FileMatcher(root,root,value=>value,['dist/**/*','package.json','!**/*.map','!**/.cache/**']);
 const patterns=[];matcher.computeParsedPatterns(patterns);
 const filter=createFilter(matcher.from,patterns,matcher.excludePatterns);
 for(const [name,directory,expected] of [['dist',true,true],['dist/main.js',false,true],['dist/chunks/.state',false,true],['package.json',false,true],['dist/main.js.map',false,false],['dist/.cache/state',false,false],['src/main.js',false,false]]){
  assert.equal(filter(path.join(root,name),{isDirectory:()=>directory}),expected,name);
 }
});

test('Installed universal matcher preserves matchBase semantics',()=>{
 const universalRequire=createRequire(require.resolve('@electron/universal'));
 const {minimatch,Minimatch}=universalRequire('minimatch');
 assert.equal(minimatch('assets/sub/readme.txt','*.txt',{matchBase:true}),true);
 assert.equal(minimatch('assets/sub/readme.txt','*.js',{matchBase:true}),false);
 const pattern=new Minimatch('!**/*.map',{dot:true});
 assert.equal(pattern.negate,true);assert.equal(pattern.match('chunks/main.js.map'),false);assert.equal(pattern.match('chunks/main.js'),true);
});

test('Legacy ASAR callable matcher remains functional and does not receive a modern-only override',async()=>{
 const asar=require('@electron/asar');
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'wirehouse-tooling-'));
 try{
  const source=path.join(directory,'source'),archive=path.join(directory,'fixture.asar');
  await fs.mkdir(path.join(source,'lib'),{recursive:true});
  await fs.writeFile(path.join(source,'main.js'),'module.exports = 42;');
  const bytes=Buffer.from('native fixture is not executable');
  await fs.writeFile(path.join(source,'lib','fixture.node'),bytes);
  await asar.createPackageWithOptions(source,archive,{unpack:'**/*.node'});
  assert.equal(asar.statFile(archive,'lib/fixture.node').unpacked,true);
  assert.deepEqual(await fs.readFile(path.join(archive+'.unpacked','lib','fixture.node')),bytes);
  assert.equal(asar.extractFile(archive,'main.js').toString(),'module.exports = 42;');
 }finally{
  asar.uncacheAll();
  assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));
  assert.ok(path.basename(directory).startsWith('wirehouse-tooling-'));
  await fs.rm(directory,{recursive:true,force:true});
 }
});
