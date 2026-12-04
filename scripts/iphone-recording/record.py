import json, os, re, signal, subprocess, time
from pathlib import Path
out=Path(os.environ['CAPTURE_DIR'])
sim=lambda *a: subprocess.check_output(['xcrun','simctl',*map(str,a)],text=True).strip()
devices=json.loads(sim('list','devices','available','-j'))['devices']
choices=[(tuple(map(int,rt.split('.iOS-')[-1].split('-'))),phone['name'],phone['udid']) for rt,phones in devices.items() if '.iOS-' in rt for phone in phones if phone['name'].startswith('iPhone') and phone.get('isAvailable')]
if not choices: raise SystemExit('No installed iPhone simulator')
version,model,udid=max(choices,key=lambda x:(x[0],x[1] in ('iPhone 17','iPhone 16','iPhone 16 Pro'),x[1]))
bundle=json.loads(Path('.local/mobile/app/build-manifest.json').read_text())['appId']
def wait(step, seconds):
    limit=time.monotonic()+seconds
    while time.monotonic()<limit:
        steps=(out/'steps').read_text().splitlines() if (out/'steps').exists() else []
        if step in steps:return
        if any(s.startswith('failed-') for s in steps):raise RuntimeError('Capture failed at '+steps[-1])
        time.sleep(0.25)
    raise RuntimeError('Timed out waiting for '+step+', steps '+repr(steps))
rec=None
try:
    sim('bootstatus',udid,'-b')
    sim('keychain',udid,'add-root-cert',out/'ca.crt')
    sim('status_bar',udid,'override','--time','9:41','--batteryState','discharging','--batteryLevel','100')
    sim('install',udid,'.local/mobile/ios-derived/Build/Products/Debug-iphonesimulator/App.app')
    sim('launch',udid,bundle)
    wait('ready',110)
    rec=subprocess.Popen(['xcrun','simctl','io',udid,'recordVideo','--codec=h264',str(out/'bytrix-manager-iphone-simulator.mp4')])
    time.sleep(1.5)
    if rec.poll() is not None: raise RuntimeError('simctl recorder failed to start')
    (out/'go').touch()
    wait('done',65)
    (out/'device.json').write_text(json.dumps({'model':model,'iOS':'.'.join(map(str,version)),'device':'Apple iPhone Simulator','physical':False,'data':'disposable, fictional training data','screens':(out/'steps').read_text().splitlines()},indent=2))
finally:
    if rec and rec.poll() is None:
        rec.send_signal(signal.SIGINT);rec.wait(timeout=45)
    sim('io',udid,'screenshot',out/'last-screen.png')
    sim('shutdown',udid)
