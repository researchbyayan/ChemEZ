const test=require('node:test');const assert=require('node:assert/strict');
const {limitPermissions}=require('./permissions.cjs');
function setup(own){let request,check;limitPermissions({setPermissionRequestHandler:fn=>{request=fn;},setPermissionCheckHandler:fn=>{check=fn;}},own);
 return {ask:(contents,permission,details)=>{let answer;request(contents,permission,value=>{answer=value;},details);return answer;},check:(contents,permission,details)=>check(contents,permission,'',details)};}
test('the app page may copy and use the microphone, and nothing else',()=>{
 const own={},{ask,check}=setup(own);
 assert.equal(ask(own,'media',{isMainFrame:true,mediaTypes:['audio']}),true);
 assert.equal(check(own,'media',{isMainFrame:true,mediaType:'audio'}),true);
 assert.equal(ask(own,'clipboard-sanitized-write',{isMainFrame:true}),true);
 for(const mediaTypes of [['video'],['audio','video'],[]])assert.equal(ask(own,'media',{isMainFrame:true,mediaTypes}),false);
 for(const permission of ['geolocation','notifications','clipboard-read','midi','hid','openExternal'])assert.equal(ask(own,permission,{isMainFrame:true}),false,permission);
 assert.equal(ask(own,'media',{isMainFrame:false,mediaTypes:['audio']}),false);
 assert.equal(ask({},'media',{isMainFrame:true,mediaTypes:['audio']}),false);
 assert.equal(check(null,'clipboard-sanitized-write',{}),false);
});
test('a remote sign-in page gets nothing',()=>{
 const {ask,check}=setup(),page={};
 for(const permission of ['media','clipboard-sanitized-write','geolocation']){assert.equal(ask(page,permission,{isMainFrame:true,mediaTypes:['audio']}),false);assert.equal(check(page,permission,{mediaType:'audio'}),false);}
});
