import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {createPushService,readPushConfig} from '../apps/api/src/services/push.js';

test('Private Google transport keeps the canonical OAuth audience and sends once',async()=>{
 const {privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
 const canonical='https://oauth2.googleapis.com/token';
 const config=readPushConfig({FCM_SERVICE_ACCOUNT_JSON:JSON.stringify({project_id:'sklad-kontur',client_email:'sender@example.invalid',private_key:privateKey.export({type:'pkcs8',format:'pem'}),token_uri:canonical}),FCM_TOKEN_REQUEST_URI:'http://private-relay/oauth/token',FCM_API_ORIGIN:'http://private-relay'});
 const calls=[];
 const service=createPushService({config,listDevices:async()=>[{platform:'android',token:'device'}],isDeviceActive:async()=>true,deleteDevices:async()=>{},fetch:async(url,options)=>{
  calls.push({url,options});
  return calls.length===1?Response.json({access_token:'access',expires_in:3600}):Response.json({name:'accepted'});
 }});
 const result=await service.send({userIds:['worker'],data:{type:'ticket_updated'},report:true});
 assert.equal(result.sent,1);assert.equal(calls.length,2);
 assert.equal(calls[0].url,'http://private-relay/oauth/token');
 const jwt=new URLSearchParams(calls[0].options.body).get('assertion');
 assert.equal(JSON.parse(Buffer.from(jwt.split('.')[1],'base64url')).aud,canonical);
 assert.equal(calls[1].url,'http://private-relay/v1/projects/sklad-kontur/messages:send');
 service.close();
});
