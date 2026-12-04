import hashlib, json, os, subprocess, time, zipfile
from pathlib import Path
out=Path(os.environ['CAPTURE_DIR'])
sim=lambda *a, timeout=60: subprocess.check_output(['xcrun','simctl',*map(str,a)],text=True,timeout=timeout).strip()
devices=json.loads(sim('list','devices','available','-j'))['devices']
choices=[(tuple(map(int,rt.split('.iOS-')[-1].split('-'))),phone['name'],phone['udid']) for rt,phones in devices.items() if '.iOS-' in rt for phone in phones if phone['name'].startswith('iPhone') and phone.get('isAvailable')]
if not choices: raise SystemExit('No installed iPhone simulator')
version,model,udid=max(choices,key=lambda x:(x[0],x[1] in ('iPhone 17','iPhone 16','iPhone 16 Pro'),x[1]))
bundle=json.loads(Path('.local/mobile/app/build-manifest.json').read_text())['appId']
def steps():
    return (out/'steps').read_text().splitlines() if (out/'steps').exists() else []
def wait(step, seconds):
    limit=time.monotonic()+seconds
    while time.monotonic()<limit:
        if step in steps(): return
        if any(s.startswith('failed-') for s in steps()):raise RuntimeError('Capture failed at '+steps()[-1])
        time.sleep(0.25)
    raise RuntimeError('Timed out waiting for '+step+', steps '+repr(steps()))
stages=('dashboard','record','discussion','notifications')
try:
    sim('bootstatus',udid,'-b',timeout=480)
    sim('keychain',udid,'add-root-cert',out/'ca.crt',timeout=420)
    sim('status_bar',udid,'override','--time','9:41','--batteryState','discharging','--batteryLevel','100')
    sim('install',udid,'.local/mobile/ios-derived/Build/Products/Debug-iphonesimulator/App.app',timeout=180)
    sim('launch',udid,bundle)
    wait('ready',110)
    frames=[]; stage_digests={}
    began=time.monotonic()
    with zipfile.ZipFile(out/'native-frames.zip','w',compression=zipfile.ZIP_STORED) as archive:
        while time.monotonic()-began<120:
            before=time.monotonic()-began
            current=steps()
            if any(s.startswith('failed-') for s in current): raise RuntimeError('Capture failed at '+current[-1])
            stage=next((s for s in reversed(current) if s in stages),None)
            name=f'frame-{len(frames):04d}.jpg'
            sim('io',udid,'screenshot','--type=jpeg',out/name,timeout=14)
            archive.write(out/name,name); frame={'file':name,'at':round(before,3),'stage':stage};frames.append(frame)
            if not (out/'go').exists(): (out/'go').touch()
            if stage and stage not in stage_digests:
                stage_digests[stage]=hashlib.sha256((out/name).read_bytes()).hexdigest()
                (out/('ack-'+stage)).touch();print(f'Captured native iPhone screen: {stage}',flush=True)
            if 'done' in current and stage==stages[-1]:break
            time.sleep(max(0,0.3-(time.monotonic()-began-before)))
        if 'done' not in steps() or len(set(stage_digests.values()))!=len(stages):raise RuntimeError('Incomplete native frames')
        archive.writestr('frames.json',json.dumps(frames))
    (out/'device.json').write_text(json.dumps({'model':model,'iOS':'.'.join(map(str,version)),'device':'Apple iPhone Simulator','physical':False,'data':'disposable, fictional training data','capture':'timed native framebuffer screenshots','frames':len(frames),'screens':steps()},indent=2))
finally:
    sim('io',udid,'screenshot',out/'last-screen.png')
    sim('shutdown',udid)
