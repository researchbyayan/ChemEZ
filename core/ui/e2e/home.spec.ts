import {test,expect,type Page} from '@playwright/test';

// The front page and how it opens Study. The Study window has its own tests, so a small stand-in shows what it was given.
const standIn=`export default function StudyWindow(props){
  const node=document.getElementById('study-stand-in')||document.body.appendChild(Object.assign(document.createElement('output'),{id:'study-stand-in'}));
  const {onTab,onClose,onConnect,...shown}=props;node.textContent=JSON.stringify(shown);window.study={onTab,onClose,onConnect};return null;
}`;
async function openHome(page:Page,{connected=true,standInStudy=true,chat=false}={}){
  if(standInStudy)await page.route('**/src/StudyWindow.tsx*',route=>route.fulfill({contentType:'text/javascript',body:standIn}));
  await page.addInitScript(({connected,chat})=>{
    localStorage.setItem('chemez-level','undergraduate');
    const chats=chat?[{id:'chat-1',title:'Ethanol polarity',pinned:false,archived:false,updated:'2026-10-29T10:00:00Z'}]:[];
    (window as unknown as {chemez:unknown}).chemez={
      request:async(command:string)=>{
        if(command==='getConfig')return {config:connected?{provider:'openai',model:'test-model',endpoint:''}:null,has_key:connected,ready:connected,warning:''};
        if(command==='listConversations')return chats;
        if(command==='getConversation')return {messages:[{id:'u',role:'user',content:{text:'Why is ethanol polar?',images:[]}},{id:'a',role:'assistant',content:[{id:'m',type:'markdown',text:'Ethanol has an O-H bond.'}]}]};
        return [];
      },
      onEvent:()=>()=>{},windowAction:async()=>true,cancel:async()=>{},saveText:async()=>true,saveImage:async()=>true,chat:async()=>{}
    };
  },{connected,chat});
  await page.goto('/');
  await expect(page.getByRole('region',{name:'Study'})).toBeVisible();
}
const cards=(page:Page)=>page.getByRole('region',{name:'Study'}).locator('.home-card');
const given=async(page:Page)=>JSON.parse(await page.locator('#study-stand-in').textContent()||'{}');

test('each home card opens its part of Study',async({page})=>{
  await openHome(page);
  await expect(cards(page).locator('b')).toHaveText(['Flashcards','Quizzes','Diagram Quiz','Guide Me']);
  let last=0;
  for(const [name,want] of [['Flashcards',{tab:'practice',section:'flashcards'}],['Quizzes',{tab:'practice',section:'quizzes'}],['Diagram Quiz',{tab:'practice',section:'naming'}],['Guide Me',{tab:'guide'}]] as const){
    await cards(page).filter({hasText:name}).first().click();
    await expect.poll(()=>given(page)).toMatchObject({...want,mode:'review',topic:'',conversationId:null,connected:true,busy:false,level:'undergraduate'});
    const {launchKey}=await given(page);expect(launchKey).toBeGreaterThan(last);last=launchKey;
    await page.evaluate(()=>(window as unknown as {study:{onClose():void}}).study.onClose());
  }
});

test('the connect banner shows only without an AI service and opens setup',async({page,context})=>{
  await openHome(page,{connected:false});
  const home=page.getByRole('region',{name:'Study'});
  await expect(home.getByText('Saved cards work without one.')).toBeVisible();
  await cards(page).first().click();
  await expect.poll(async()=>(await given(page)).connected).toBe(false);
  await home.getByRole('button',{name:'Connect a service'}).click();
  await expect(page.locator('dialog.settings[open]')).toBeVisible();
  const other=await context.newPage();await openHome(other);
  await expect(other.locator('.settings-trigger')).toContainText('test-model');
  await expect(other.locator('.home-connect')).toHaveCount(0);
});

test('Study opens from the sidebar and from a chat, and a new chat closes it',async({page})=>{
  await openHome(page,{chat:true});
  await expect(page.locator('.study-from-chat')).toHaveCount(0);
  await page.getByRole('button',{name:'Study',exact:true}).click();
  await expect.poll(()=>given(page)).toMatchObject({tab:'practice',mode:'review',conversationId:null});
  await page.evaluate(()=>(window as unknown as {study:{onClose():void}}).study.onClose());
  await page.getByRole('button',{name:'Ethanol polarity',exact:true}).click();
  await expect(page.getByRole('region',{name:'Study'})).toHaveCount(0);
  await page.screenshot({path:'test-results/home-chat-header.png'});
  await page.getByRole('button',{name:'Make flashcards from this chat'}).click();
  await expect.poll(()=>given(page)).toMatchObject({tab:'practice',section:'flashcards',mode:'generate',conversationId:'chat-1'});
  await page.evaluate(()=>(window as unknown as {study:{onTab(tab:string):void}}).study.onTab('progress'));
  await expect.poll(()=>given(page)).toMatchObject({tab:'progress',mode:'review'});
  await expect(page.getByRole('button',{name:'Study',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.keyboard.press('ControlOrMeta+Shift+O');
  await expect(page.getByRole('button',{name:'Study',exact:true})).toHaveAttribute('aria-pressed','false');
  await expect(page.getByRole('region',{name:'Study'})).toBeVisible();
});

test('the card pictures stop for Reduce Motion and while Study covers them',async({page})=>{
  await openHome(page);
  const animations=()=>page.locator('.home-picture').evaluateAll(nodes=>nodes.flatMap(node=>node.getAnimations({subtree:true})).map(item=>item.playState));
  expect(new Set(await animations())).toEqual(new Set(['running']));
  await cards(page).first().click();
  await expect.poll(async()=>[...new Set(await animations())]).toEqual(['paused']);
  await page.emulateMedia({reducedMotion:'reduce'});
  expect(await animations()).toEqual([]);
  await expect(page.locator('.is-naming .home-right text')).toHaveText('2-methylbutane');
  await expect(page.locator('.home-picture.is-naming')).toHaveCSS('background-image',/linear-gradient/);
  // At rest every picture shows its finished state.
  for(const part of ['.is-quizzes .home-right','.is-naming .home-right','.home-step.s3','.home-dot-lit.d3'])await expect(page.locator(part)).toHaveCSS('opacity','1');
  await page.screenshot({path:'test-results/home-reduced-motion.png'});
});

test('cards are reached and opened from the keyboard with a visible focus ring',async({page})=>{
  await openHome(page);
  // The cards are the last stop in the tab order, so start on the first one and walk along.
  await cards(page).first().focus();
  for(const [index,name] of ['Flashcards','Quizzes','Diagram Quiz','Guide Me'].entries()){
    if(index)await page.keyboard.press('Tab');
    const card=cards(page).filter({has:page.locator('b',{hasText:name})});
    await expect(card).toBeFocused();await expect(card).toHaveCSS('outline-style','solid');
  }
  await page.keyboard.press('Enter');
  await expect.poll(async()=>(await given(page)).tab).toBe('guide');
});

for(const [width,height] of [[1320,880],[1024,700],[840,620],[760,620]])for(const floating of [false,true])test(`home fits a ${width}x${height} window${floating?' with the floating chatbox':''}`,async({page})=>{
  await page.setViewportSize({width,height});
  if(floating)await page.addInitScript(()=>localStorage.setItem('chemez-composer-docked','off'));
  await openHome(page,{connected:false});
  await expect(page.locator('.home-connect')).toBeVisible();
  const layout=()=>page.evaluate(()=>{
    const main=document.querySelector('main')!,box=(selector:string)=>Array.from(document.querySelectorAll(selector)).map(node=>{const r=node.getBoundingClientRect();return {selector,left:r.left,right:r.right,top:r.top,bottom:r.bottom};});
    return {boxes:['.topbar','.welcome h1','.welcome>p','.composer','.composer-caption','.home-connect','.home-cards'].flatMap(box),cards:box('.home-card'),spare:main.scrollHeight-main.clientHeight,wide:main.scrollWidth-main.clientWidth,
      clipped:Array.from(document.querySelectorAll('.home-text>*')).filter(node=>node.scrollWidth>node.clientWidth+1).length,left:main.getBoundingClientRect().left};
  });
  await page.waitForTimeout(900);
  const before=await layout();
  for(let i=1;i<before.boxes.length;i++)expect(before.boxes[i].top,before.boxes[i].selector).toBeGreaterThanOrEqual(before.boxes[i-1].bottom-1);
  for(const card of before.cards){expect(card.left).toBeGreaterThanOrEqual(before.left);expect(card.right).toBeLessThanOrEqual(width);expect(card.bottom).toBeLessThanOrEqual(height);}
  expect(before.spare).toBeLessThanOrEqual(0);expect(before.wide).toBeLessThanOrEqual(0);expect(before.clipped).toBe(0);
  if(!floating)await page.screenshot({path:`test-results/home-${width}x${height}.png`});
  // Moving to and from the message box never shifts the cards.
  await page.locator('#question').hover();await page.waitForTimeout(300);await page.mouse.move(width-5,height-5);await page.waitForTimeout(500);
  expect((await layout()).cards).toEqual(before.cards);
  await page.locator('#question').fill('Draw\na\nlong\nquestion\nhere');
  const after=await layout();
  expect(after.boxes.find(item=>item.selector==='.home-cards')!.top).toBeGreaterThanOrEqual(after.boxes.find(item=>item.selector==='.composer-caption')!.bottom-1);
});

test('the cards open the real Study window on the right tab',async({page})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await openHome(page,{standInStudy:false,connected:false});
  const study=page.getByRole('dialog',{name:'Study'});
  for(const [name,tab] of [['Flashcards','Practice'],['Quizzes','Practice'],['Diagram Quiz','Practice'],['Guide Me','Guide Me']]){
    const card=cards(page).filter({has:page.locator('b',{hasText:name})});
    await card.click();
    await expect(study.getByRole('tab',{name:tab,exact:true})).toHaveAttribute('aria-selected','true');
    if(tab==='Practice')await expect(study.getByRole('tab',{name,exact:true})).toHaveAttribute('aria-selected','true');
    await study.evaluate(node=>Promise.all(node.getAnimations({subtree:true}).filter(item=>item.effect?.getComputedTiming().iterations!==Infinity).map(item=>item.finished)));
    await page.screenshot({path:`test-results/home-opens-${name.toLowerCase().replace(' ','-')}.png`});
    await page.keyboard.press('Escape');
    await expect(study).toHaveCount(0);await expect(card).toBeFocused();
  }
  expect(errors).toEqual([]);
});
