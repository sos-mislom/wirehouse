import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareMessengerLink,validatedMessengerLink} from '../apps/web/src/platform/messenger-link.ts';
const url='https://t.me/warehousecontourbot?start=wh_'+'A'.repeat(24);
test('Only exact HTTPS messenger destinations and opaque payloads can leave the application',()=>{
 assert.equal(validatedMessengerLink('telegram',url),url);
 for(const bad of [url.replace('https:','http:'),url.replace('t.me','t.me.attacker.invalid'),url+'&next=https://evil.invalid',url+'#fragment','javascript:alert(1)','https://t.me/warehousecontourbot?start=userid-123'])assert.throws(()=>validatedMessengerLink('telegram',bad));
 assert.throws(()=>validatedMessengerLink('vk',url));
 assert.equal(validatedMessengerLink('vk','https://vk.me/club123?ref=wh_'+'B'.repeat(24)+'&ref_source=wirehouse').startsWith('https://vk.me/club123'),true);
});
test('The click reserves one browser window, closes failed preparations, and never opens an unchecked response',()=>{
 const actions=[];let closed=false;
 const popup={get closed(){return closed;},close(){closed=true;actions.push('close');},opener:{},location:{replace(value){actions.push(value);}},document:{title:'',body:{textContent:''},head:{append(){}},createElement(){return{};}}};
 const env={native:false,popup:()=>{actions.push('reserve');return popup;},navigate:()=>{throw Error('web app must stay open');}};
 const prepared=prepareMessengerLink('telegram',env);assert.deepEqual(actions,['reserve']);assert.equal(popup.opener,null);
 assert.equal(prepared.open(url),true);prepared.cancel();assert.deepEqual(actions,['reserve',url]);
 const failed=prepareMessengerLink('telegram',env);assert.throws(()=>failed.open('https://evil.invalid'));failed.cancel();assert.equal(closed,true);
});
test('Native navigation hands the validated universal link to the installed Capacitor delegate, with no blank WebView',()=>{
 const actions=[];const prepared=prepareMessengerLink('telegram',{native:true,popup:()=>{throw Error('No native popup');},navigate:value=>actions.push(value)});
 assert.equal(prepared.open(url),true);prepared.cancel();assert.deepEqual(actions,[url]);
 const blocked=prepareMessengerLink('telegram',{native:false,popup:()=>null,navigate:()=>{throw Error('No web navigation');}});assert.equal(blocked.open(url),false);
});
