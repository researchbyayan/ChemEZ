// Flashcards, quizzes and progress have no online backup, so this browser keeps the server's sealed copy of them.
const open=()=>new Promise<IDBDatabase>((resolve,reject)=>{
  const request=indexedDB.open('chemez',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('study');
  request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
});
async function run<T>(mode:IDBTransactionMode,work:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
  const db=await open();
  try{
    return await new Promise((resolve,reject)=>{
      const transaction=db.transaction('study',mode),request=work(transaction.objectStore('study'));
      transaction.oncomplete=()=>resolve(request.result);transaction.onerror=transaction.onabort=()=>reject(transaction.error);
    });
  }finally{db.close();}
}
export const readCopy=(account:string)=>run<string|undefined>('readonly',store=>store.get(account));
export const writeCopy=(account:string,copy:string)=>run('readwrite',store=>store.put(copy,account));
export const dropCopy=(account:string)=>run('readwrite',store=>store.delete(account));
