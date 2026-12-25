import {randomUUID} from 'node:crypto';
import {getStorage} from 'firebase-admin/storage';
import {HttpsError} from 'firebase-functions/v2/https';

const cache=new Map();
const file=key=>{
  if(!/^banners\/[0-9a-f-]{36}\.webp$/.test(key)) throw new Error('Invalid banner path');
  return getStorage().bucket('hs-bokseong.firebasestorage.app').file(key);
};

// Check the signature before sharp parses the file. Its SVG and HEIF decoders must never see an upload.
function acceptedImage(bytes) {
  const text=(start,end)=>bytes.toString('latin1',start,end);
  return text(0,8)==='\x89PNG\r\n\x1a\n' || text(0,3)==='\xff\xd8\xff' || (text(0,4)==='RIFF' && text(8,12)==='WEBP');
}

export async function encodeBanner(value) {
  const invalid=()=>new HttpsError('invalid-argument','5MB 이하의 PNG, JPEG, WebP 이미지를 선택하세요. 최대 1,600만 화소입니다.');
  if(typeof value!=='string' || !value.length || value.length>6990508) throw invalid();
  const input=Buffer.from(value,'base64');
  if(input.length>5242880 || input.toString('base64')!==value || !acceptedImage(input)) throw invalid();
  const {default:sharp}=await import('sharp');
  try {
    const image=sharp(input,{limitInputPixels:16000000,failOn:'error'});
    const {format,pages}=await image.metadata();
    if(!['png','jpeg','webp'].includes(format) || pages>1) throw invalid();
    return await image.rotate().resize(1440,1440,{fit:'inside',withoutEnlargement:true}).webp({quality:86}).toBuffer();
  } catch { throw invalid(); }
}

export const bannerStorage={
  async put(bytes) {
    const key='banners/'+randomUUID()+'.webp';
    await file(key).save(bytes,{resumable:false,preconditionOpts:{ifGenerationMatch:0},
      metadata:{contentType:'image/webp',cacheControl:'private, max-age=60'}});
    return key;
  },
  async remove(key) {
    cache.delete(key);
    await file(key).delete({ignoreNotFound:true});
  },
  async url(key) {
    const hit=cache.get(key);
    if(hit && hit.expires>Date.now()+120000) return hit.value;
    const expires=Date.now()+600000;
    const value=file(key).getSignedUrl({version:'v4',action:'read',expires}).then(([url])=>url);
    if(cache.size>=160) cache.delete(cache.keys().next().value);
    cache.set(key,{expires,value});
    try { return await value; } catch(error) { cache.delete(key); throw error; }
  }
};
