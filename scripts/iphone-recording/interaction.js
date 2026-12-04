/* Installed only in the disposable simulator build by the recording workflow. */
(async function () {
  const base='https://127.0.0.1:9443/__presentation/';
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const until=async fn=>{for(let i=0;i<180;i++){const value=await fn();if(value)return value;await sleep(250)}throw Error('timeout')};
  const visible=selector=>Array.from(document.querySelectorAll(selector)).find(e=>e.getClientRects().length);
  const event=async name=>{const r=await fetch(base+name,{cache:'no-store'});if(!r.ok)throw Error('controller');return r.text()};
  const capture=async stage=>{await event(stage);await until(async()=>await event('ack-'+stage)==='ack')};
  let stage='session';
  try {
    await until(()=>window.Capacitor?.nativePromise);
    if (!sessionStorage.getItem('presentation-opened')){
      const response=await fetch(base+'session',{cache:'no-store'});
      const session=await response.json();
      await window.Capacitor.nativePromise('WarehouseSecureSession','write',{session});
      sessionStorage.setItem('presentation-opened','1');location.reload();return;
    }
    stage='dashboard';
    const row=await until(()=>Array.from(document.querySelectorAll('.dashboard-ticket-list strong')).find(e=>e.textContent.includes('Освещение в зоне погрузки')));
    await document.fonts.ready;await event('ready');
    await until(async()=>await event('go')==='go');await capture('dashboard');await sleep(3400);
    row.scrollIntoView({block:'nearest',behavior:'smooth'});await sleep(900);row.click();
    stage='record';await until(()=>visible('.ticket-record-title h2')?.textContent.includes('Освещение'));await capture('record');await sleep(4000);
    const discussion=await until(()=>Array.from(document.querySelectorAll('[role=tab],.workspace-tabs button')).find(e=>e.getClientRects().length&&/Обсуждение|Чат/.test(e.textContent+' '+e.getAttribute('aria-label'))));
    discussion.click();stage='discussion';
    await until(()=>visible('.conversation-message'));await capture('discussion');await sleep(4500);
    stage='notifications';
    const bell=await until(()=>visible('.mobile-app-bar .account-notifications-button'));bell.click();
    await until(()=>visible('[role=dialog],dialog[open]'));await capture('notifications');await sleep(4000);
    await event('done');
  }catch{await event('failed-'+stage).catch(()=>{})}
})();
