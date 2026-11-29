export type PhotoCapture = {capturedAt:string|null;captureLocalTime:string|null};
const absent:PhotoCapture={capturedAt:null,captureLocalTime:null};
// Read only the JPEG EXIF calendar/time and optional explicit UTC offset before
// canvas compression removes EXIF. A missing camera offset stays a local
// calendar value; file-modification time never masquerades as capture time.
export function jpegCapture(bytes:ArrayBuffer):PhotoCapture {
 try{
  const data=new DataView(bytes);
  if(data.byteLength<12||data.getUint16(0)!==0xffd8)return {...absent};
  let start=2;
  while(start+4<=data.byteLength){
   if(data.getUint8(start)!==255)break;
   const marker=data.getUint8(start+1);if(marker===0xda||marker===0xd9)break;
   if(marker===0x01||(marker>=0xd0&&marker<=0xd7)){start+=2;continue;}
   const size=data.getUint16(start+2);if(size<2||start+2+size>data.byteLength)break;
   const begin=start+4,end=start+2+size;
   if(marker===0xe1&&end-begin>=14&&String.fromCharCode(...new Uint8Array(bytes,begin,6))==="Exif\0\0"){
    const tiff=begin+6,order=data.getUint16(tiff),little=order===0x4949;
    if(!little&&order!==0x4d4d)return {...absent};
    const inside=(p:number,n:number)=>p>=tiff&&p+n<=end;
    if(data.getUint16(tiff+2,little)!==42)return {...absent};
    const tags=new Map<number,string>(),visited=new Set<number>();
    const walk=(offset:number,depth:number)=>{
     const pos=tiff+offset;if(depth>2||visited.has(pos)||!inside(pos,2))return;visited.add(pos);
     const count=data.getUint16(pos,little);if(count>256||!inside(pos+2,count*12))return;
     for(let i=0;i<count;i++){
      const entry=pos+2+i*12,tag=data.getUint16(entry,little),type=data.getUint16(entry+2,little),length=data.getUint32(entry+4,little);
      if(tag===0x8769&&type===4&&length===1){walk(data.getUint32(entry+8,little),depth+1);continue;}
      if(![0x9003,0x9004,0x0132,0x9011,0x9012,0x9010].includes(tag)||type!==2||length<2||length>64)continue;
      const value=length<=4?entry+8:tiff+data.getUint32(entry+8,little);if(!inside(value,length))continue;
      tags.set(tag,String.fromCharCode(...new Uint8Array(bytes,value,length)).replace(/\0.*$/,"").trim());
     }
    };
    walk(data.getUint32(tiff+4,little),0);
    const tag=tags.has(0x9003)?0x9003:tags.has(0x9004)?0x9004:0x0132;
    const match=tags.get(tag)?.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
    if(!match)return {...absent};
    const [year,month,day,hour,minute,second]=match.slice(1).map(Number);
    const test=new Date(Date.UTC(year,month-1,day,hour,minute,second));
    if(year<1900||test.getUTCFullYear()!==year||test.getUTCMonth()!==month-1||test.getUTCDate()!==day||hour>23||minute>59||second>59)return {...absent};
    const local=`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`;
    const offset=tags.get(tag===0x9003?0x9011:tag===0x9004?0x9012:0x9010);
    if(offset&&/^[+-](0\d|1[0-4]):[0-5]\d$/.test(offset)&&!Number.isNaN(Date.parse(local+offset)))return {capturedAt:new Date(local+offset).toISOString(),captureLocalTime:local};
    return {capturedAt:null,captureLocalTime:local};
   }
   start+=size+2;
  }
 }catch{/* Corrupt metadata must not block an otherwise valid image upload. */}
 return {...absent};
}
export async function readPhotoCapture(file:File):Promise<PhotoCapture>{
 if(file.type!=="image/jpeg")return {...absent};
 try{return jpegCapture(await file.slice(0,512*1024).arrayBuffer());}catch{return {...absent};}
}
