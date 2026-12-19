import {afterEach,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {prepareImage} from './prepareImage';

afterEach(()=>vi.unstubAllGlobals());
function browser(encode=true){
  const close=vi.fn(),draw=vi.fn(),blob=new Blob(['compressed'],{type:'image/webp'});
  const bitmap=vi.fn(async()=>({width:700,height:400,close}));vi.stubGlobal('createImageBitmap',bitmap);
  vi.stubGlobal('document',{createElement:()=>({width:0,height:0,getContext:()=>({drawImage:draw}),toBlob:(done:(value:Blob|null)=>void)=>queueMicrotask(()=>done(encode?blob:null))})});
  vi.stubGlobal('FileReader',class{result='data:image/webp;base64,Y29tcHJlc3NlZA==';onload?:()=>void;readAsDataURL(){this.onload?.();}});
  return {close,bitmap,draw};
}
it('prepares async WebP attachments and releases decoded pixels',async()=>{
  const state=browser();const file=new File([readFileSync('evaluation/fixtures/ethanol.png')],'question.png',{type:'image/png'});
  const image=await prepareImage(file);expect(image.mime).toBe('image/webp');expect(image.dataUrl).toMatch(/^data:image\/webp/);expect(state.close).toHaveBeenCalledOnce();expect(state.draw).toHaveBeenCalledOnce();
});
it('releases pixels even if image encoding fails',async()=>{
  const state=browser(false);const file=new File([readFileSync('evaluation/fixtures/ethanol.png')],'question.png',{type:'image/png'});
  await expect(prepareImage(file)).rejects.toThrow('could not be prepared');expect(state.close).toHaveBeenCalledOnce();
});
it('rejects unsupported files before decoding',async()=>{
  const state=browser();await expect(prepareImage(new File(['<svg/>'],'x.svg',{type:'image/svg+xml'}))).rejects.toThrow('Use PNG');expect(state.bitmap).not.toHaveBeenCalled();
});
