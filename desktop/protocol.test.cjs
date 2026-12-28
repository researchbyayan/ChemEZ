const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolveRoute,requestBody,studyBody,signedOutStudy}=require('./protocol.cjs');
test('IPC only permits explicit routes and valid conversation IDs',()=>{
  assert.deepEqual(resolveRoute('getConfig'),['GET','/config']);
  assert.throws(()=>resolveRoute('arbitraryFetch'));
  assert.throws(()=>resolveRoute('getConversation','../../credentials'));
  assert.throws(()=>resolveRoute('rewindConversation',{id:'../../credentials',before_message_id:'bad'}));
  assert.deepEqual(resolveRoute('searchConversations','C# + O'),['GET','/conversations/search?q=C%23%20%2B%20O']);
  assert.throws(()=>resolveRoute('updateConversation',{id:'../../credentials',title:'Name',pinned:true}));
  assert.deepEqual(resolveRoute('updateConversation',{id:'12345678-1234-1234-1234-123456789abc',title:'Name',pinned:true}),['PATCH','/conversations/12345678-1234-1234-1234-123456789abc']);
  assert.deepEqual(resolveRoute('getConversation','12345678-1234-1234-1234-123456789abc'),['GET','/conversations/12345678-1234-1234-1234-123456789abc']);
});
test('3D structure requests carry only a bounded SMILES string',()=>{
  assert.deepEqual(resolveRoute('structure3d',{smiles:'CCO'}),['POST','/structure/3d']);
  assert.throws(()=>resolveRoute('structure3d',{smiles:'C'.repeat(2001)}));
  assert.throws(()=>resolveRoute('structure3d','CCO'));
});

test('publication resolution accepts bounded citation text only',()=>{
  assert.deepEqual(resolveRoute('resolveCitation',{citation:'An explicit article title'}),['POST','/references/resolve']);
  assert.throws(()=>resolveRoute('resolveCitation',{citation:'short'}));
  assert.throws(()=>resolveRoute('resolveCitation',{citation:'x'.repeat(601)}));
  assert.throws(()=>resolveRoute('resolveCitation',{url:'https://example.org'}));
});

const id='12345678-1234-1234-1234-123456789abc';
test('study commands resolve to fixed routes',()=>{
  const cases=[
    ['tutorList',undefined,'GET','/tutor/sessions'],
    ['tutorList',{conversation_id:id},'GET','/tutor/sessions?conversation_id='+id],
    ['tutorStart',{question:'Why is ethanol less acidic than phenol?',level:'undergraduate'},'POST','/tutor/sessions'],
    ['tutorReply',{id,text:'Resonance'},'POST',`/tutor/sessions/${id}/reply`],
    ['tutorAction',{id,action:'hint'},'POST',`/tutor/sessions/${id}/action`],
    ['listFlashcards',undefined,'GET','/study/flashcards'],
    ['listFlashcards',{due_only:true,topic:'Acids & bases'},'GET','/study/flashcards?due_only=true&topic=Acids+%26+bases'],
    ['createFlashcard',{topic:'Moles',front:'n = ?',back:'m/M'},'POST','/study/flashcards'],
    ['generateFlashcards',{topic:'Moles',count:5},'POST','/study/flashcards/generate'],
    ['reviewFlashcard',{id,rating:'good',fsrs:{due:'2026-01-01T00:00:00Z'}},'POST',`/study/flashcards/${id}/review`],
    ['deleteFlashcard',id,'DELETE','/study/flashcards/'+id],
    ['listQuizzes',undefined,'GET','/study/quizzes'],
    ['generateQuiz',{conversation_id:id,count:4,question_types:'mixed'},'POST','/study/quizzes/generate'],
    ['gradeQuizQuestion',{id,question_id:'q1',selected_index:0},'POST',`/study/quizzes/${id}/grade-question`],
    ['completeQuiz',{id,results:[{question_id:'q1',correct:true}]},'POST',`/study/quizzes/${id}/complete`],
    ['listNaming',undefined,'GET','/study/naming'],
    ['startNaming',{group:'alkanes',count:5,style:'choose'},'POST','/study/naming/start'],
    ['answerNaming',{id,question_id:'q1',selected_index:2},'POST',`/study/naming/${id}/answer`],
    ['completeNaming',{id},'POST',`/study/naming/${id}/complete`],
    ['deleteQuiz',{id},'DELETE','/study/quizzes/'+id],
    ['getMastery',undefined,'GET','/mastery'],
    ['getMastery',{source:'guide_me',limit:10},'GET','/mastery?source=guide_me&limit=10'],
    ['clearMastery',undefined,'DELETE','/mastery/results'],
    ['clearMastery',{topic:'Acids & bases'},'DELETE','/mastery/results?topic=Acids%20%26%20bases'],
  ];
  for(const [command,payload,...route] of cases)assert.deepEqual(resolveRoute(command,payload),route,command);
});
test('study commands refuse bad IDs, oversized text and unknown values',()=>{
  const bad=[
    ['tutorList',{conversation_id:'../x'}],['tutorStart',{question:'  '}],['tutorStart',{question:'x'.repeat(4001)}],['tutorStart',{question:'x',level:'expert'}],
    ['tutorReply',{id:'../bad',text:'hi'}],['tutorReply',{id,text:'x'.repeat(4001)}],['tutorAction',{id,action:'reveal_everything'}],
    ['listFlashcards',{due_only:'yes'}],['listFlashcards',{topic:'x'.repeat(121)}],['createFlashcard',{topic:'a',front:'b'}],['createFlashcard',{topic:'a',front:'b',back:'x'.repeat(1501)}],
    ['generateFlashcards',{}],['generateFlashcards',undefined],['generateFlashcards',{topic:'a',count:21}],['generateQuiz',{topic:'a',count:16}],['generateQuiz',{topic:'a',question_types:'essay'}],
    ['reviewFlashcard',{id,rating:'perfect',fsrs:{}}],['deleteFlashcard','../../credentials'],['deleteQuiz',undefined],
    ['gradeQuizQuestion',{id,question_id:'q1',answer:'x'.repeat(4001)}],['gradeQuizQuestion',{id,question_id:'q1',selected_index:'0'}],['completeQuiz',{id,results:[]}],
    ['startNaming',{group:'alkanes',count:7,style:'choose'}],['startNaming',{group:'alkanes',count:5,style:'draw'}],['answerNaming',{id:'../x',question_id:'q1'}],['answerNaming',{id,question_id:'q1',answer:'x'.repeat(201)}],['completeNaming',{}],
    ['getMastery',{source:'diagram_quiz'}],['getMastery',{limit:101}],['clearMastery',{topic:'x'.repeat(201)}],
    ['recordQuizResult',{topic:'a',source:'quiz',correct:1,total:1}],
  ];
  for(const [command,payload] of bad)assert.throws(()=>resolveRoute(command,payload),Error,command);
});
test('study request bodies carry only their own fields',()=>{
  assert.deepEqual(studyBody('tutorReply',{id,text:'Resonance',extra:1}),{text:'Resonance'});
  assert.deepEqual(studyBody('gradeQuizQuestion',{id,question_id:'q1',selected_index:0}),{question_id:'q1',selected_index:0});
  assert.deepEqual(studyBody('generateQuiz',{topic:'Moles',count:3,api_key:'x'}),{topic:'Moles',count:3});
  assert.deepEqual(studyBody('answerNaming',{id,question_id:'q1',answer:'butane',smiles:'CCCC'}),{question_id:'q1',answer:'butane'});
  for(const command of ['listQuizzes','getMastery','deleteQuiz','clearMastery','getConfig','toString'])assert.equal(studyBody(command,{id}),undefined);
});
test('nobody signed in: study lists are empty and changes are refused',()=>{
  assert.deepEqual(signedOutStudy('tutorList'),[]);
  assert.deepEqual(signedOutStudy('listQuizzes'),{quizzes:[]});
  assert.equal(signedOutStudy('listFlashcards').total_count,0);
  assert.equal(signedOutStudy('getMastery').overall.attempts,0);
  for(const command of ['tutorStart','createFlashcard','completeQuiz','deleteQuiz','clearMastery'])assert.throws(()=>signedOutStudy(command),/Sign in/);
  assert.equal(signedOutStudy('getConfig'),undefined);
});
test('request bodies carry only what the backend needs',()=>{
  const id='a'.repeat(36);
  assert.deepEqual(requestBody('updateConversation',{id,title:'T',pinned:true,archived:false,extra:1}),{title:'T',pinned:true,archived:false});
  assert.deepEqual(requestBody('suggestQuestion',{id,mode:'concise'}),{mode:'concise',command:''});
  assert.deepEqual(requestBody('tutorReply',{id,text:'Resonance',extra:1}),{text:'Resonance'});
  assert.equal(requestBody('getConfig'),undefined);
});
