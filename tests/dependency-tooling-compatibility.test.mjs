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

test("Capacitor and the desktop packager can unpack and create compressed archives", async (t) => {
  const builderRequire = createRequire(require.resolve("app-builder-lib/package.json"));
  const { create } = builderRequire("tar");
  const { extractTemplate } = require("@capacitor/cli/dist/util/template.js");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bytrix-archive-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, "package.json"), "{}");
  const file = path.join(directory, "app.tgz");
  await create({ file, gzip: true, portable: true, cwd: directory, prefix: "app" }, ["package.json"]);
  const target = path.join(directory, "out");
  await extractTemplate(file, target);
  assert.equal(await fs.readFile(path.join(target, "app", "package.json"), "utf8"), "{}");
});

test("node-gyp installs headers from a local file and a streamed download", async (t) => {
  const { createServer } = await import("node:http");
  const { createHash } = await import("node:crypto");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  const { create } = createRequire(require.resolve("app-builder-lib/package.json"))("tar");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bytrix-headers-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const version = "24.11.0";
  const prefix = "node-v" + version;
  const archive = prefix + "-headers.tar.gz";
  const file = path.join(directory, archive);
  const header = "#define BYTRIX_HEADER 1\n";
  await fs.writeFile(path.join(directory, "node.h"), header);
  await fs.writeFile(path.join(directory, "sample.txt"), "excluded");
  await create({ file, cwd: directory, prefix, gzip: true }, ["node.h", "sample.txt"]);

  const library = "win-" + process.arch + "/node.lib";
  const files = new Map([[archive, await fs.readFile(file)], [library, Buffer.from("library fixture")]]);
  const sums = [...files].map(([name, bytes]) =>
    createHash("sha256").update(bytes).digest("hex") + "  " + name
  ).join("\n");
  files.set("SHASUMS256.txt", Buffer.from(sums + "\n"));
  const server = createServer((request, response) => {
    const bytes = files.get(request.url.replace("/v" + version + "/", ""));
    response.writeHead(bytes ? 200 : 404);
    response.end(bytes);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const cli = require.resolve("node-gyp/bin/node-gyp.js");
  for (const mode of ["download", "file"]) {
    const cache = path.join(directory, mode);
    const args = [cli, "install", version, "--devdir=" + cache, "--dist-url=" + base, "--noproxy=127.0.0.1"];
    if (mode === "file") args.push("--tarball=" + file);
    await run(process.execPath, args, { timeout: 30000 });
    assert.equal(await fs.readFile(path.join(cache, version, "node.h"), "utf8"), header);
    await assert.rejects(fs.access(path.join(cache, version, "sample.txt")), { code: "ENOENT" });
  }
});
