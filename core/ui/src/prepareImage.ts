import {imageDimensions,MAX_IMAGE_BYTES,MAX_IMAGE_EDGE} from '../../shared/image-input.mjs';
import {timed} from './performance';
import type {ImageAttachment} from './types';

export async function prepareImage(file:File):Promise<ImageAttachment>{
  const finish=timed('image.prepare');
  if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('Use PNG, JPEG or WebP images.');
  if(file.size>MAX_IMAGE_BYTES)throw new Error('Choose an image smaller than 15 MB.');
  const dimensions=imageDimensions(await file.arrayBuffer());
  const scale=Math.min(1,MAX_IMAGE_EDGE/Math.max(dimensions.width,dimensions.height));
  const bitmap=await createImageBitmap(file,{resizeWidth:Math.max(1,Math.round(dimensions.width*scale)),resizeHeight:Math.max(1,Math.round(dimensions.height*scale)),resizeQuality:'high'});
  try{
    const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
    const context=canvas.getContext('2d');if(!context)throw new Error('Image processing is unavailable.');
    context.drawImage(bitmap,0,0);
    // Async encoding keeps input responsive; preserve alpha and use a high quality for small labels.
    const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('The image could not be prepared.')),'image/webp',.94));
    if(!['image/webp','image/png'].includes(blob.type))throw new Error('The image could not be prepared.');
    const dataUrl=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('The image could not be read.'));reader.readAsDataURL(blob);});
    const data=dataUrl.split(',')[1];if(data.length>8_000_000)throw new Error('The processed image is too large. Try a smaller image.');
    finish(file.size,blob.size);
    return {name:file.name||'Pasted image',mime:blob.type as ImageAttachment['mime'],data,dataUrl};
  }finally{bitmap.close();}
}
export function attachmentFile(image:ImageAttachment){
  const bytes=Uint8Array.from(atob(image.data),char=>char.charCodeAt(0));
  return new File([bytes],image.name,{type:image.mime});
}
