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
// Phrase preservation: quoted trigger phrases of the pre-trim descriptions must survive.
const BASE='7e614553f6c7d72201e1f5eb9d9287160d8115eb';
const cp=require('child_process');
const desc=s=>{const fm=s.split(/\n---/)[0];if(/disable-model-invocation:\s*true/.test(fm))return null;
  return fm.split('\n').filter(l=>/^(description|when_to_use):/.test(l)).join('\n');};
const git=a=>cp.execFileSync('git',a,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']});
let avail=true;try{git(['cat-file','-e',BASE+'^{commit}']);}catch{avail=false;}
test('trimmed descriptions keep quoted trigger phrases',{skip:avail?false:'git or commit '+BASE+' unavailable (shallow clone?)'},()=>{
  const sd=path.join(root,'bajzi','skills'),lost=[];
  for(const n of fs.readdirSync(sd)){const f=path.join(sd,n,'SKILL.md');if(!fs.existsSync(f))continue;
    const cur=desc(fs.readFileSync(f,'utf8'));if(cur===null)continue;
    let old;try{old=desc(git(['show',`${BASE}:bajzi/skills/${n}/SKILL.md`]));}catch{continue;}
    for(const m of (old||'').match(/"[^"]+"/g)||[])if(!cur.includes(m))lost.push(n+': '+m);}
  assert.deepStrictEqual(lost,[]);
});
