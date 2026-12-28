declare const protocol:{
  resolveRoute(command:string,payload?:unknown):[string,string];
  requestBody(command:string,payload?:unknown):unknown;
  studyBody(command:string,payload?:unknown):unknown;
  signedOutStudy(command:string):unknown;
};
export = protocol;
