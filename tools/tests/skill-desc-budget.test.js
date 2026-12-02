const test=require('node:test'),assert=require('node:assert'),fs=require('fs'),path=require('path');
const root=path.join(__dirname,'..','..');
// Budget: bajzi + bajzi-cowork model-invocable description/when_to_use chars (<= 65% of the 5243-char pre-trim total).
const BUDGET=3408;
test('skill description start-up budget',()=>{
  let t=0;
  for(const d of ['bajzi','bajzi-cowork']){const sd=path.join(root,d,'skills');
    for(const n of fs.readdirSync(sd)){const f=path.join(sd,n,'SKILL.md');if(!fs.existsSync(f))continue;
      const fm=fs.readFileSync(f,'utf8').split(/\n---/)[0];
      if(/disable-model-invocation:\s*true/.test(fm))continue;
      for(const l of fm.split('\n'))if(/^(description|when_to_use):/.test(l))t+=l.replace(/^\w+:\s*/,'').length;}}
  assert.ok(t<=BUDGET,`descriptions total ${t} > ${BUDGET}`);
});
