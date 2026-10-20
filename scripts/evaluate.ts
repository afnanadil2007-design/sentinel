import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {Store} from '../src/store.js';
import {newMonitor,recordObservation} from '../src/lifecycle.js';
import {Agent} from '../src/agent.js';
import {verifyNumbers} from '../src/verification.js';
import {validateAction} from '../src/schema.js';
import type {Outcome,Incident} from '../src/types.js';
type Scenario = {id:string;kind:string;sequence?:Outcome[];expected?:string;tool?:string;action?:string;args?:unknown;text?:string;evidence?:string[];unverified?:string[]};
const scenarios=JSON.parse(readFileSync('evaluation/scenarios.json','utf8')) as Scenario[];
const results=scenarios.map(s=>{
  const store=new Store(':memory:');
  try{
    let actual:unknown,pass=false;
    if(s.kind==='detection'){
      store.putMonitor(newMonitor({id:'fixture',name:'Evaluation fixture',kind:'http',target:'https://example.invalid',mode:'sample'}));
      for(const [i,outcome] of s.sequence!.entries())recordObservation(store,{id:`obs-${i}`,monitorId:'fixture',at:1_000_000+i*60_000,outcome,message:'Deterministic fixture',latencyMs:null,statusCode:null,daysRemaining:null,source:'evaluation fixture',mode:'sample'});
      actual=store.list<Incident>('incidents')[0]?.state??'none';pass=actual===s.expected;
    }else if(s.kind==='verification'){
      actual=verifyNumbers(s.text!,s.evidence!);pass=JSON.stringify(actual)===JSON.stringify(s.unverified);
    }else{
      try{if(s.kind==='tool')new Agent(store).call(s.tool!,s.args);else validateAction(s.action,s.args);actual='allowed';}
      catch{actual='refused';pass=true;}
    }
    return {id:s.id,kind:s.kind,pass,actual};
  }finally{store.close();}
});
const groups=Object.fromEntries([...new Set(results.map(r=>r.kind))].map(kind=>[kind,{passed:results.filter(r=>r.kind===kind&&r.pass).length,total:results.filter(r=>r.kind===kind).length}]));
const report={method:'Deterministic synthetic regression scenarios; not a model benchmark or real-world accuracy estimate',sampleSize:results.length,passed:results.filter(r=>r.pass).length,failed:results.filter(r=>!r.pass).length,groups,results};
mkdirSync('evidence',{recursive:true});writeFileSync('evidence/evaluation.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({sampleSize:report.sampleSize,passed:report.passed,failed:report.failed,groups}));if(report.failed)process.exitCode=1;
