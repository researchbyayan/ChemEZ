import {expect,test,type Page} from '@playwright/test';

// A server left running keeps its pretend accounts, so every run uses new ones.
const run=Date.now().toString(36);
const problems:string[]=[];
test.beforeEach(({page})=>{
  problems.length=0;
  page.on('pageerror',error=>problems.push(error.message));
  page.on('console',message=>{if(message.type()==='error'&&/Content.Security|Refused|violates/i.test(message.text()))problems.push(message.text());});
});
test.afterEach(()=>expect(problems).toEqual([]));

async function aboutYou(page:Page){
  await page.getByLabel(/name/i).first().fill('Ana');
  await page.getByLabel(/birth year|year of birth/i).fill('2000');
  await page.getByLabel(/country/i).selectOption({label:'Canada'});
  await page.getByRole('checkbox').first().check();
  await page.getByRole('button',{name:/continue|save|start/i}).last().click();
  // The service setup window opens next by itself, so wait for this window to go, not for every window.
  await expect(page.getByLabel(/birth year|year of birth/i)).toHaveCount(0);
}
async function signIn(page:Page,email:string){
  await page.goto('/chemez/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password').fill('practice-password');
  await page.getByRole('button',{name:'Log in',exact:true}).click();
  await aboutYou(page);
}
async function connect(page:Page){
  // It opens by itself for someone new; reopen it only if it did not.
  const services=page.locator('[data-service=openai]');
  await services.waitFor({timeout:3000}).catch(()=>page.getByRole('button',{name:'Model settings'}).click());
  await services.click();
  await page.getByLabel('API key',{exact:true}).fill('sk-'+'a'.repeat(40));
  await page.getByRole('button',{name:/Save & connect/}).click();
  await page.getByRole('button',{name:/Start chatting/}).click({timeout:20000});
}
async function ask(page:Page,text:string){
  await page.locator('.composer textarea').click({force:true});
  await page.locator('.composer textarea').fill(text);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Aspirin is an ester.').last()).toBeVisible({timeout:20000});
  await expect(page.locator('.messages img').first()).toBeVisible();
}

test('email sign-in, a real drawing, and everything is still there after a reload',async({page})=>{
  await signIn(page,run+'reload@example.com');
  await expect(page.getByLabel('Minimize window')).toHaveCount(0);
  await expect(page.getByLabel('Voice dictation')).toHaveCount(0);
  await connect(page);
  await ask(page,'What is aspirin?');
  await page.reload();
  await expect(page.locator('.history button').first()).toBeVisible();
  await page.locator('.history button').first().click();
  await expect(page.getByText('Aspirin is an ester.')).toBeVisible();
  await expect(page.locator('.topbar .settings-trigger')).toContainText('pretend-model');
  await page.screenshot({path:'test-results/web-desktop.png'});
});

test('flashcards come back when the server has forgotten them',async({page})=>{
  await signIn(page,run+'cards@example.com');
  const count=()=>page.evaluate(()=>window.chemez.request('listFlashcards' as never) as Promise<unknown>) as Promise<{total_count:number}>;
  await page.evaluate(()=>window.chemez.request('createFlashcard' as never,{topic:'Esters',front:'Aspirin?',back:'An ester'} as never));
  expect((await count()).total_count).toBe(1);
  await page.waitForTimeout(1000);
  // A new working copy on the server, as after a restart: the first answer asks the page for its study items.
  const session=await page.context().cookies();
  await page.evaluate(()=>window.chemez.signOut!());
  await page.context().addCookies(session);
  await page.reload();
  await expect.poll(async()=>(await count()).total_count).toBe(1);
});

test('Publik sign-in opens in a frame above the sign-in window',async({page})=>{
  await page.goto('/chemez/');
  await page.getByRole('button',{name:'Sign in with Publik'}).click();
  await page.getByRole('button',{name:'Close Publik'}).click();
  await expect(page.locator('.sign-in-status')).toContainText('did not finish');
  await page.getByRole('button',{name:'Sign in with Publik'}).click();
  await page.frameLocator('iframe[title=Publik]').getByRole('button',{name:'Continue'}).click();
  await aboutYou(page);
  await expect(page.locator('.topbar .settings-trigger')).toContainText('publik-balanced');
  await ask(page,'What is aspirin?');
  await page.getByRole('button',{name:'Model settings'}).click();
  await expect(page.getByText('You’ve used 25%')).toBeVisible();
  await page.getByRole('button',{name:'Get a plan'}).click();
  await page.frameLocator('iframe[title=Publik]').getByRole('button',{name:'Continue'}).click();
  await expect(page.locator('.publik-frame')).toHaveCount(0);
});

test('About you can be left with its close button, and Escape does not leave it',async({page})=>{
  await page.goto('/chemez/');
  await page.getByLabel('Email address').fill(run+'unsure@example.com');await page.getByLabel('Password').fill('practice-password');
  await page.getByRole('button',{name:'Log in',exact:true}).click();
  const form=page.getByRole('dialog',{name:'About you'});await expect(form).toBeVisible();await expect(form.getByLabel('Name')).toBeFocused();
  await page.keyboard.press('Escape');await expect(form).toBeVisible();await expect(form.getByRole('button',{name:'Sign out'})).toBeVisible();
  await page.screenshot({path:'test-results/web-about-you.png'});
  await form.getByRole('button',{name:'Close About you'}).click();
  await expect(page.getByRole('button',{name:'Sign in with Publik'})).toBeVisible();await expect(form).toHaveCount(0);
});

test('signing out shows the sign-in window and leaves no chats',async({page})=>{
  await signIn(page,run+'leaver@example.com');
  await connect(page);await ask(page,'What is aspirin?');
  await page.getByRole('button',{name:'Account',exact:true}).click();
  await page.getByRole('button',{name:'Log out'}).click();
  await expect(page.getByRole('heading',{name:'Sign in to ChemEZ'})).toBeVisible();
  await expect(page.locator('.history button')).toHaveCount(0);
  expect((await page.context().cookies()).filter(cookie=>/session|_ai/.test(cookie.name))).toEqual([]);
});

test('a Google problem is explained on return',async({page})=>{
  await page.goto('/chemez/?signin=Google+sign-in+did+not+finish.');
  await expect(page.locator('.sign-in-status')).toHaveText('Google sign-in did not finish.');
  expect(page.url()).not.toContain('signin');
});

test.describe('on a phone',()=>{
  test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  test('fits, and the menu opens and closes',async({page})=>{
    await signIn(page,run+'phone@example.com');
    await page.screenshot({path:'test-results/web-phone-home.png'});
    await connect(page);
    await ask(page,'What is aspirin?');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({path:'test-results/web-phone-chat.png'});
    await page.getByRole('button',{name:'Expand sidebar'}).click();
    await expect(page.locator('.sidebar .new-chat')).toBeInViewport();
    await page.screenshot({path:'test-results/web-phone-menu.png'});
    await page.locator('.sidebar .new-chat').click();
    await expect(page.locator('.sidebar .new-chat')).not.toBeVisible();
  });
});
