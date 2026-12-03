import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApiServer } from "../apps/api/src/http/server-transport.js";
import { verifiedDatabaseUrl } from "../apps/api/src/persistence/pool.js";

const git = process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Git");
const gitTool = (relative, global) => git && existsSync(path.join(git, relative)) ? path.join(git, relative) : global;
const openssl = gitTool("usr/bin/openssl.exe", "openssl");
const bash = gitTool("bin/bash.exe", "bash");
const tar = gitTool("usr/bin/tar.exe", "tar");
const run = (binary, args, cwd) => execFileSync(binary, args, { cwd, windowsHide:true, stdio: ["ignore","pipe","pipe"] });

test("API TLS validates its loopback name; the Database and LISTEN connection require full chain verification", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "bytrix-tls-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  run(openssl, ["req","-newkey","rsa:2048","-nodes","-x509","-days","1","-subj","/CN=api","-addext","subjectAltName=DNS:api,IP:127.0.0.1","-keyout","key.pem","-out","public.pem"], dir);
  const cert = path.join(dir,"public.pem"), key = path.join(dir,"key.pem");
  assert.throws(() => createApiServer(() => {}, { API_TLS_CERT_FILE:cert }), /Both API TLS/);
  const server = createApiServer((req,res) => res.end("ready"), { API_TLS_CERT_FILE:cert,API_TLS_KEY_FILE:key });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => new Promise(resolve=>server.close(resolve)));
  const request = options => new Promise((resolve,reject) => {
    https.get({host:"127.0.0.1",port:server.address().port,agent:false,...options}, res => {
      let text=""; res.setEncoding("utf8"); res.on("data", chunk=>text+=chunk); res.on("end",()=>resolve(text));
    }).on("error",reject);
  });
  const ca = await readFile(cert);
  assert.equal(await request({ca}),"ready");
  await assert.rejects(request({ca,servername:"other.invalid"}), {code:"ERR_TLS_CERT_ALTNAME_INVALID"});
  const url = new URL(verifiedDatabaseUrl("postgresql://db/example?sslmode=disable&application_name=api", cert));
  assert.equal(url.searchParams.get("sslmode"),"verify-full");
  assert.equal(url.searchParams.get("sslrootcert"),cert);
  assert.equal(url.searchParams.get("application_name"),"api");
});

test("paired archive and deployment settings can be sealed with a public key; the second write preserves the original ciphertext", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "bytrix-seal-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  for (const sub of ["pair","sealed"]) await mkdir(path.join(dir,sub));
  const files = ["database.dump","uploads.tar.gz","SHA256SUMS","deployment.env","compose.yml","web-release.txt"];
  for (const file of files) await writeFile(path.join(dir,"pair",file),"private-fixture-"+file);
  run(openssl, ["req","-newkey","rsa:2048","-nodes","-x509","-days","1","-subj","/CN=backup-recipient","-keyout","key.pem","-out","public.pem"], dir);
  const args=[path.resolve("infra/deploy/seal-backup.sh").replaceAll("\\","/"), "pair","public.pem","sealed"];
  run(bash,args,dir);
  const archive = path.join(dir,"sealed","pair.tar.cms"), first = await readFile(archive);
  assert.equal(first.includes("private-fixture"),false);
  assert.throws(()=>run(bash,args,dir));
  assert.deepEqual(await readFile(archive),first);
  run(openssl,["cms","-decrypt","-binary","-inform","DER","-in","sealed/pair.tar.cms","-recip","public.pem","-inkey","key.pem","-out","opened.tar"],dir);
  for (const f of files) assert.equal(run(tar,["-xOf","opened.tar",f],dir).toString(),"private-fixture-"+f);
  const damaged=Buffer.from(first);
  damaged[Math.floor(damaged.length/2)]^=1;
  await writeFile(path.join(dir,"damaged.cms"),damaged);
  assert.throws(()=>run(openssl,["cms","-decrypt","-binary","-inform","DER","-in","damaged.cms","-recip","public.pem","-inkey","key.pem","-out","damaged.tar"],dir));
});
