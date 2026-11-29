import test from "node:test";
import assert from "node:assert/strict";
import {jpegCapture} from "../apps/web/src/platform/photo-metadata.ts";
function jpeg(date="2026:11:29 14:05:06",offset="+05:00",little=true){
 const data=new ArrayBuffer(100),v=new DataView(data);v.setUint16(0,little?0x4949:0x4d4d);v.setUint16(2,42,little);v.setUint32(4,8,little);
 v.setUint16(8,1,little);v.setUint16(10,0x8769,little);v.setUint16(12,4,little);v.setUint32(14,1,little);v.setUint32(18,26,little);
 v.setUint16(26,offset?2:1,little);
 const tag=(pos,id,text,where)=>{v.setUint16(pos,id,little);v.setUint16(pos+2,2,little);v.setUint32(pos+4,text.length+1,little);v.setUint32(pos+8,where,little);new Uint8Array(data,where,text.length).set(Buffer.from(text,"ascii"));};
 tag(28,0x9003,date,58);if(offset)tag(40,0x9011,offset,80);
 const raw=Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe1,0,108]),Buffer.from("Exif\0\0"),Buffer.from(data),Buffer.from([0xff,0xd9])]);
 return raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength);
}
test("Photo capture preserves the camera offset in both TIFF byte orders",()=>{
 for(const order of [true,false])assert.deepEqual(jpegCapture(jpeg(undefined,undefined,order)),{capturedAt:"2026-11-29T09:05:06.000Z",captureLocalTime:"2026-11-29T14:05:06"});
});
test("Missing camera timezone retains the calendar text without inventing an instant",()=>assert.deepEqual(jpegCapture(jpeg(undefined,"")),{capturedAt:null,captureLocalTime:"2026-11-29T14:05:06"}));
test("Corrupt offsets, invalid dates and ordinary JPEGs do not become guessed capture dates",()=>{
 assert.deepEqual(jpegCapture(jpeg("2026:02:31 10:00:00")),{capturedAt:null,captureLocalTime:null});
 const damaged=jpeg();new DataView(damaged).setUint32(30,0xffffffff,true);
 assert.deepEqual(jpegCapture(damaged),{capturedAt:null,captureLocalTime:null});
 assert.deepEqual(jpegCapture(new Uint8Array([255,216,255,217]).buffer),{capturedAt:null,captureLocalTime:null});
});
