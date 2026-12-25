import {beforeEach,expect,it,vi} from 'vitest';
import {forgetFolders,loadFolders,saveFolders} from './chatFolders';

beforeEach(()=>{
  const data=new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>void data.set(k,v),removeItem:(k:string)=>void data.delete(k)});
});

it('gives earlier folders to the first account only',()=>{
  saveFolders({key:'',folders:['Exam'],chatFolders:{c1:'Exam'}});
  expect(loadFolders('a')).toEqual({key:'a',folders:['Exam'],chatFolders:{c1:'Exam'}});
  expect(loadFolders('b')).toEqual({key:'b',folders:[],chatFolders:{}});
  expect(loadFolders('').folders).toEqual([]);
  expect(loadFolders('a').folders).toEqual(['Exam']);
});

it('forgets a deleted account and nothing else',()=>{
  saveFolders({key:'a',folders:['Exam'],chatFolders:{}});saveFolders({key:'b',folders:['Lab'],chatFolders:{}});
  forgetFolders('a');
  expect(loadFolders('a').folders).toEqual([]);
  expect(loadFolders('b').folders).toEqual(['Lab']);
});
