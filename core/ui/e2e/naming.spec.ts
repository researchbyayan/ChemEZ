import {test,expect,type Page} from '@playwright/test';

async function openQuiz(page:Page, failure='' ) {
  await page.addInitScript(failure=>{
    localStorage.setItem('chemez-level','undergraduate');
    const calls:unknown[]=[];
    Object.assign(window,{calls,chemez:{
      onEvent:()=>()=>{},windowAction:async()=>true,
      request:async(command:string,payload:Record<string,unknown>)=>{
        if(command==='getConfig')return {config:null,ready:false,has_key:false,warning:''};
        if(command==='listNaming')return {groups:[{id:'alkanes',label:'Alkanes',count:16}]};
        if(command.endsWith('Naming'))calls.push({command,payload});
        if(command==='startNaming')return {id:'quiz',style:payload.style,label:'Alkanes',
          questions:Array.from({length:Number(payload.count)},(_,i)=>({
            id:String(i),formula:'C₃H₈',svg:'<svg xmlns="http://www.w3.org/2000/svg" width="100px" height="50px" viewBox="0 0 100 50"><path d="M10 35L50 12L90 35" stroke="white" fill="none"/></svg>',
            options:payload.style==='choose'?['butane','propane','pentane','hexane']:null
          }))};
        if(command==='answerNaming'){
          if(failure){const message=failure;failure='';throw new Error(message);}
          return {question_id:payload.question_id,correct:payload.selected_index===1||payload.answer==='propane',
            answer:'propane',correct_index:1,also:[],common:[],reason:'Three carbons give prop.',note:''};
        }
        if(command==='getMastery')return (window as unknown as {mastery?:unknown}).mastery ?? [];
        if(command==='completeNaming')return {correct:4,total:5,score:.8};
        return [];
      }
    }});
  },failure);
  await page.goto('/');
  await page.locator('.home-card').filter({hasText:'Diagram Quiz'}).click();
  const quiz=page.locator('.naming');
  await quiz.getByRole('button',{name:'Alkanes 16'}).click();
  return quiz;
}

test('keyboard choices survive a tab change and save once',async({page})=>{
  const quiz=await openQuiz(page);
  await quiz.getByText('Start',{exact:true}).click();
  await expect(quiz.getByRole('img')).toHaveAttribute('alt','Structure of the compound to name');
  await expect(quiz.locator('.study-card-meta')).toBeFocused();
  await expect(quiz.getByRole('img')).toHaveCSS('width','200px');
  await expect(quiz.getByRole('img')).toHaveCSS('filter',/invert\(1\).*hue-rotate/);
  await expect(quiz.locator('.study-option.correct,.study-option.wrong')).toHaveCount(0);
  await page.getByRole('tab',{name:'Flashcards'}).click();
  await page.keyboard.press('2');
  await page.getByRole('tab',{name:'Diagram Quiz'}).click();
  for(let i=0;i<5;i++){
    await expect(quiz.getByText('Question '+(i+1)+' of 5')).toBeVisible();
    await page.keyboard.press(i?'2':'1');
    await expect(quiz.getByText(i?'Correct':'Not quite',{exact:true})).toBeVisible();
    await expect(quiz.locator('.study-option')).toHaveCount(4);
    await expect(quiz.locator('.study-option.correct')).toContainText('Correct answer');
    await expect(quiz.locator('.study-option.wrong')).toHaveCount(i?0:1);
    if(!i)await expect(quiz.locator('.study-option.wrong')).toContainText('Your answer');
    await expect(quiz.getByRole('button',{name:i===4?'Finish':'Next'})).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await expect(quiz.getByText('80%')).toBeVisible();
  await expect(quiz.getByText('4 of 5 correct. Saved to your progress.')).toBeVisible();
  await expect(quiz.locator('.naming-miss')).toContainText('Three carbons give prop.');
  await expect(quiz.getByRole('img')).toHaveCount(1);
  const calls=await page.evaluate(()=>(window as unknown as {calls:unknown[]}).calls);
  expect(calls).toHaveLength(7);
  expect(calls[0]).toMatchObject({payload:{group:'alkanes',style:'choose',count:5}});
  expect(calls[6]).toMatchObject({command:'completeNaming',payload:{id:'quiz'}});
  await quiz.getByText('Choose Another Group').click();
  await expect(quiz.getByText('Start')).toBeVisible();
});

test('typing numbers keeps the answer through a retry',async({page})=>{
  const quiz=await openQuiz(page,'Check failed');
  await quiz.getByText('Type the Name').click();
  await quiz.getByText('Start').click();
  const input=quiz.getByRole('textbox');
  await input.pressSequentially('2-methylbutane');
  await input.press('Enter');
  await expect(quiz.getByRole('alert')).toBeVisible();
  await expect(input).toHaveValue('2-methylbutane');
  await input.press('Enter');
  await expect(quiz.getByText('Not quite')).toBeVisible();
  await expect(input).toHaveValue('2-methylbutane');
  await expect(input).not.toBeEditable();
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
});

test('an expired quiz offers a new start',async({page})=>{
  const quiz=await openQuiz(page,'This quiz is no longer open. Start a new one.');
  await quiz.getByText('Start').click();
  await quiz.getByText('butane',{exact:false}).first().click();
  await quiz.getByText('Start a New Quiz').click();
  await expect(quiz.getByText('Question 1 of 5')).toBeVisible();
});

test('practising a topic from Progress leaves no old quiz open',async({page})=>{
  await page.addInitScript(()=>{
    const topic={key:'iupac naming: alkanes',topic:'IUPAC naming: Alkanes',mastery:88,weighted_accuracy:88,accuracy:90,tier:'mastered',tier_label:'Mastered',attempts:1,total_questions:10,total_correct:9,last_practiced:null,sources:{quiz:{attempts:1,correct:9,total:10,accuracy:90}}};
    Object.assign(window,{mastery:{overall:{mastery:88,tier:'mastered',tier_label:'Mastered',topics_count:1,mastered_count:1,attempts:1,total_questions:10,total_correct:9,accuracy:90,last_practiced:null},topics:[topic],recent:[]}});
  });
  const quiz=await openQuiz(page);
  await quiz.getByRole('button',{name:/^All Groups/}).click();
  await quiz.getByText('Start').click();
  await expect(quiz.getByText('Question 1 of 5')).toBeVisible();
  await page.getByRole('tab',{name:'Progress'}).click();
  await page.locator('#study-panel-progress').getByRole('button',{name:/^Practice/}).click();
  await expect(quiz.getByText('Question 1 of 5')).toHaveCount(0);
  await expect(quiz.getByRole('button',{name:'Alkanes 16'})).toHaveAttribute('aria-pressed','true');
});
