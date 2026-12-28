'use strict';
// Shared by the isolated preload and main process. There is no arbitrary fetch IPC.
const UUID = /^[a-f0-9-]{36}$/;
const LEVELS = ['school', 'undergraduate', 'graduate'];
const PROGRESS_SOURCES = ['flashcard', 'quiz', 'guide_me'];
const TUTOR_ACTIONS = ['hint', 'show_solution', 'go_back', 'next', 'reset'];
const RATINGS = ['again', 'hard', 'good', 'easy'];
const SELF_GRADES = ['correct', 'partial', 'incorrect'];
const routes = Object.freeze({
  saveVisionConfig: ['PUT','/config/vision'], deleteVisionConfig: ['DELETE','/config/vision'], testVisionConnection: ['POST','/config/vision/test'],
  resolveCitation: ['POST','/references/resolve'],
  loadModels: ['POST','/config/models'], getConfig: ['GET','/config'], saveConfig: ['PUT','/config'],
  deleteKey: ['DELETE','/credentials'], testConnection: ['POST','/config/test'],
  listConversations: ['GET','/conversations'],
  listDiagrams: ['GET','/diagrams'], structure3d: ['POST','/structure/3d'], analyseStructure: ['POST','/structure/analysis'],
  getConversation: ['GET','/conversations/'], deleteConversation: ['DELETE','/conversations/'],
  listQuizzes: ['GET','/study/quizzes'], listNaming: ['GET','/study/naming']
});
const isId = value => typeof value === 'string' && UUID.test(value);
const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const need = (ok, message) => { if (!ok) throw new Error(message); };
const withQuery = (route, params) => { const query = params.toString(); return ['GET', route + (query ? '?' + query : '')]; };
function needSource(payload, maxCount) {
  need(payload && typeof payload === 'object', 'Choose a topic or a chat first.');
  need(payload.topic == null || (typeof payload.topic === 'string' && payload.topic.length <= 120), 'Use a topic of 120 characters or fewer.');
  need(payload.conversation_id == null || isId(payload.conversation_id), 'Invalid conversation ID.');
  need(payload.topic?.trim() || payload.conversation_id, 'Choose a topic or a chat first.');
  need(payload.count === undefined || (Number.isInteger(payload.count) && payload.count >= 1 && payload.count <= maxCount), `Choose between 1 and ${maxCount}.`);
  need(payload.level === undefined || LEVELS.includes(payload.level), 'Invalid learner level.');
}
/** Flashcards, quizzes, Guide Me and progress. Undefined for every other command. */
function studyRoute(command, payload) {
  switch (command) {
    case 'tutorList':
      need(payload == null || (typeof payload === 'object' && (payload.conversation_id == null || isId(payload.conversation_id))), 'Invalid conversation ID.');
      return withQuery('/tutor/sessions', new URLSearchParams(payload?.conversation_id ? {conversation_id: payload.conversation_id} : {}));
    case 'tutorStart':
      need(payload && isText(payload.question, 4000), 'Enter a question of up to 4,000 characters.');
      need(payload.conversation_id == null || isId(payload.conversation_id), 'Invalid conversation ID.');
      need(payload.level === undefined || LEVELS.includes(payload.level), 'Invalid learner level.');
      return ['POST', '/tutor/sessions'];
    case 'tutorReply':
      need(payload && isId(payload.id) && isText(payload.text, 4000), 'Enter an answer of up to 4,000 characters.');
      return ['POST', `/tutor/sessions/${payload.id}/reply`];
    case 'tutorAction':
      need(payload && isId(payload.id) && TUTOR_ACTIONS.includes(payload.action), 'Invalid Guide Me action.');
      return ['POST', `/tutor/sessions/${payload.id}/action`];
    case 'listFlashcards': {
      need(payload == null || typeof payload === 'object', 'Invalid flashcard filter.');
      const params = new URLSearchParams();
      if (payload?.due_only !== undefined) {
        need(typeof payload.due_only === 'boolean', 'Invalid flashcard filter.');
        params.set('due_only', String(payload.due_only));
      }
      if (payload?.topic != null && payload.topic !== '') {
        need(typeof payload.topic === 'string' && payload.topic.length <= 120, 'Invalid flashcard topic.');
        params.set('topic', payload.topic);
      }
      return withQuery('/study/flashcards', params);
    }
    case 'createFlashcard':
      need(payload && isText(payload.topic, 120) && isText(payload.front, 600) && isText(payload.back, 1500), 'Fill in the topic (up to 120 characters), question (600) and answer (1,500).');
      need(payload.hint === undefined || (typeof payload.hint === 'string' && payload.hint.length <= 400), 'Use a hint of 400 characters or fewer.');
      need(payload.conversation_id == null || isId(payload.conversation_id), 'Invalid conversation ID.');
      return ['POST', '/study/flashcards'];
    case 'generateFlashcards':
      needSource(payload, 20);
      return ['POST', '/study/flashcards/generate'];
    case 'reviewFlashcard':
      need(payload && isId(payload.id) && RATINGS.includes(payload.rating) && payload.fsrs && typeof payload.fsrs === 'object', 'Invalid flashcard review.');
      return ['POST', `/study/flashcards/${payload.id}/review`];
    case 'generateQuiz':
      needSource(payload, 15);
      need(payload.question_types === undefined || ['mixed', 'mcq', 'short_answer'].includes(payload.question_types), 'Invalid question type.');
      return ['POST', '/study/quizzes/generate'];
    case 'gradeQuizQuestion':
      need(payload && isId(payload.id) && isText(payload.question_id, 100), 'Invalid quiz question.');
      need(payload.selected_index == null || Number.isInteger(payload.selected_index), 'Invalid option.');
      need(payload.answer == null || (typeof payload.answer === 'string' && payload.answer.length <= 4000), 'Use an answer of 4,000 characters or fewer.');
      need(payload.self_grade == null || SELF_GRADES.includes(payload.self_grade), 'Invalid self-grade.');
      return ['POST', `/study/quizzes/${payload.id}/grade-question`];
    case 'completeQuiz':
      need(payload && isId(payload.id) && Array.isArray(payload.results) && payload.results.length >= 1 && payload.results.length <= 50, 'Invalid quiz results.');
      return ['POST', `/study/quizzes/${payload.id}/complete`];
    case 'startNaming':
      need(payload && isText(payload.group, 40) && [5, 10, 15].includes(payload.count) && ['choose', 'type'].includes(payload.style), 'Invalid IUPAC quiz.');
      return ['POST', '/study/naming/start'];
    case 'answerNaming':
      need(payload && isId(payload.id) && isText(payload.question_id, 40), 'Invalid quiz question.');
      need(payload.selected_index == null || Number.isInteger(payload.selected_index), 'Invalid option.');
      need(payload.answer == null || (typeof payload.answer === 'string' && payload.answer.length <= 200), 'Use a name of 200 characters or fewer.');
      return ['POST', `/study/naming/${payload.id}/answer`];
    case 'completeNaming':
      need(payload && isId(payload.id), 'Invalid IUPAC quiz.');
      return ['POST', `/study/naming/${payload.id}/complete`];
    case 'deleteFlashcard':
    case 'deleteQuiz': {
      const id = typeof payload === 'string' ? payload : payload?.id;
      need(isId(id), 'Invalid study item.');
      return ['DELETE', (command === 'deleteQuiz' ? '/study/quizzes/' : '/study/flashcards/') + id];
    }
    case 'getMastery': {
      need(payload == null || typeof payload === 'object', 'Invalid progress filter.');
      const params = new URLSearchParams();
      if (payload?.source != null) {
        need(PROGRESS_SOURCES.includes(payload.source), 'Invalid progress source.');
        params.set('source', payload.source);
      }
      if (payload?.limit !== undefined) {
        need(Number.isInteger(payload.limit) && payload.limit >= 1 && payload.limit <= 100, 'Invalid progress limit.');
        params.set('limit', String(payload.limit));
      }
      return withQuery('/mastery', params);
    }
    case 'clearMastery': {
      need(payload == null || typeof payload === 'object', 'Invalid progress topic.');
      const topic = payload?.topic;
      if (topic == null || topic === '') return ['DELETE', '/mastery/results'];
      need(isText(topic, 200), 'Invalid progress topic.');
      return ['DELETE', '/mastery/results?topic=' + encodeURIComponent(topic)];
    }
  }
}
const pick = (value, keys) => Object.fromEntries(keys.filter(key => value?.[key] !== undefined).map(key => [key, value[key]]));
const BODY_FIELDS = Object.freeze({
  tutorStart: ['question', 'conversation_id', 'level'], tutorReply: ['text'], tutorAction: ['action'],
  createFlashcard: ['topic', 'front', 'back', 'hint', 'conversation_id'], generateFlashcards: ['topic', 'conversation_id', 'count', 'level'],
  reviewFlashcard: ['rating', 'fsrs'], generateQuiz: ['topic', 'conversation_id', 'count', 'question_types', 'level'],
  gradeQuizQuestion: ['question_id', 'selected_index', 'answer', 'self_grade'], completeQuiz: ['results'],
  startNaming: ['group', 'count', 'style'], answerNaming: ['question_id', 'selected_index', 'answer'], completeNaming: []
});
/** The JSON body main.cjs sends for a study command; undefined for study reads, deletes and every other command. */
const studyBody = (command, payload) => Object.hasOwn(BODY_FIELDS, command) ? pick(payload, BODY_FIELDS[command]) : undefined;
/** What a study command gives while nobody is signed in: empty lists for reads, an error for changes, undefined for other commands. */
function signedOutStudy(command) {
  switch (command) {
    case 'tutorList': return [];
    case 'listFlashcards': return {cards: [], due_count: 0, total_count: 0, topics: []};
    case 'listQuizzes': return {quizzes: []};
    case 'listNaming': return {groups: []};
    case 'getMastery': return {
      overall: {mastery: 0, tier: 'just_started', tier_label: 'Just started', topics_count: 0, mastered_count: 0, attempts: 0, total_questions: 0, total_correct: 0, accuracy: 0, last_practiced: null},
      topics: [], recent: []
    };
    case 'deleteFlashcard': case 'deleteQuiz': case 'clearMastery': throw new Error('Sign in to ChemEZ first.');
  }
  if (Object.hasOwn(BODY_FIELDS, command)) throw new Error('Sign in to ChemEZ first.');
}
function resolveRoute(command, payload) {
  const study = studyRoute(command, payload);
  if (study) return study;
  if (command === 'searchConversations') {
    if (typeof payload !== 'string' || payload.length > 200) throw new Error('Invalid search query.');
    return ['GET','/conversations/search?q='+encodeURIComponent(payload)];
  }
  if (command === 'rewindConversation') {
    if (!payload || !/^[a-f0-9-]{36}$/.test(payload.id) || !/^[a-f0-9-]{36}$/.test(payload.before_message_id)) throw new Error('Invalid retry request.');
    return ['POST','/conversations/'+payload.id+'/rewind'];
  }
  if (command === 'suggestQuestion') {
    if (!payload || !/^[a-f0-9-]{36}$/.test(payload.id) || !['concise','balanced','mechanism'].includes(payload.mode) || (payload.command && !/^[a-z]{2,20}$/.test(payload.command))) throw new Error('Invalid suggestion request.');
    return ['POST','/conversations/'+payload.id+'/suggest'];
  }
  if (command === 'updateConversation') {
    if (!payload || typeof payload.id !== 'string' || !/^[a-f0-9-]{36}$/.test(payload.id) || typeof payload.title !== 'string' || !payload.title.trim() || payload.title.length > 80 || typeof payload.pinned !== 'boolean') throw new Error('Invalid conversation update.');
    return ['PATCH','/conversations/' + payload.id];
  }
  if ((command === 'structure3d' || command === 'analyseStructure') && (!payload || typeof payload.smiles !== 'string' || !payload.smiles || payload.smiles.length > 2000)) throw new Error('Invalid structure request.');
  if(command==='resolveCitation'&&(!payload||typeof payload.citation!=='string'||payload.citation.length<15||payload.citation.length>600))throw new Error('Invalid citation request.');
  const route = routes[command];
  if (!route) throw new Error('Unsupported desktop command.');
  if (command === 'getConversation' || command === 'deleteConversation') {
    if (typeof payload !== 'string' || !/^[a-f0-9-]{36}$/.test(payload)) throw new Error('Invalid conversation ID.');
    return [route[0], route[1] + payload];
  }
  return route;
}
/** The JSON body for any command; undefined when it has none. */
const requestBody = (command, payload) => command === 'resolveCitation' ? {citation:payload.citation} : command === 'rewindConversation' ? {before_message_id:payload.before_message_id} : command === 'suggestQuestion' ? {mode:payload.mode,command:payload.command||''} : command === 'updateConversation' ? {title:payload.title,pinned:payload.pinned,...(typeof payload.archived==='boolean'?{archived:payload.archived}:{})} : ['structure3d','analyseStructure'].includes(command) ? {smiles:payload.smiles} : ['saveConfig','saveVisionConfig','loadModels'].includes(command) ? payload : studyBody(command,payload);
module.exports = { resolveRoute, requestBody, studyBody, signedOutStudy };
