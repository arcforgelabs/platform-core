import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {MAX_HTML, validNotes, type Binding, type Note, type Outcome, type Review} from './model.ts';
const digest=(x:string)=>createHash('sha256').update(x).digest('hex');
export class ReviewStore {
  private db: DatabaseSync;
  constructor(dir: string) {
    mkdirSync(dir,{recursive:true,mode:0o700});
    this.db=new DatabaseSync(join(dir,'reviews.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY, body TEXT NOT NULL);');
  }
  close(){this.db.close();}
  publish(binding: Binding, title: string, html: string, expected: string, incarnation: string): Review {
    if (!incarnation || incarnation.length>128 || !binding.agentId || !binding.sessionKey || !title.trim() || title.length>120 || Buffer.byteLength(html)>MAX_HTML || !html.trim() || digest(html)!==expected) throw new Error('Invalid artifact or SHA-256 mismatch. Read every byte before publishing.');
    const revision=digest(html), id=digest(JSON.stringify([binding.agentId,binding.sessionKey,incarnation,revision]));
    const existing=this.db.prepare('SELECT body FROM reviews WHERE id=?').get(id);
    if(existing) return JSON.parse(existing.body as string);
    const review:Review={id,revision,title,html,bytes:Buffer.byteLength(html),incarnation,binding,notes:[],version:0,attempts:[]};
    this.transaction(()=>{this.quota(Buffer.byteLength(JSON.stringify(review)));this.db.prepare('INSERT INTO reviews VALUES (?,?)').run(id,JSON.stringify(review));});
    return review;
  }
  get(binding: Binding,id:string): Review {
    if(!/^[a-f0-9]{64}$/.test(id))throw new Error('Invalid review ID.');
    const row=this.db.prepare('SELECT body FROM reviews WHERE id=?').get(id);
    if(!row)throw new Error('Review not found.');
    const r=JSON.parse(row.body as string) as Review;
    if(r.binding.sessionKey!==binding.sessionKey || r.binding.agentId!==binding.agentId)throw new Error('Review belongs to another session.');
    return r;
  }
  save(binding:Binding,id:string,version:number,notes:Note[],assertCurrent:()=>void): Review {
    if(!validNotes(notes))throw new Error('Invalid notes.');
    return this.mutate(binding,id,version,r=>{
      const locked=new Set(r.attempts.filter(a=>a.outcome!=='rejected').flatMap(a=>a.noteIds));
      for(const n of r.notes)if(locked.has(n.id) && JSON.stringify(notes.find(v=>v.id===n.id))!==JSON.stringify(n))throw new Error('Keep notes from a pending or admitted handoff unchanged.');
      r.notes=notes;
    },assertCurrent);
  }
  begin(binding:Binding,id:string,version:number,requestId:string,noteIds:string[],assertCurrent:()=>void): Review {
    if(!/^[a-f0-9-]{36}$/.test(requestId) || !noteIds.length || noteIds.length>50 || new Set(noteIds).size!==noteIds.length)throw new Error('Invalid handoff.');
    return this.mutate(binding,id,version,r=>{
      if(r.attempts.length>=100)throw new Error('Handoff history limit reached.');
      if(r.attempts.some(a=>a.id===requestId))throw new Error('Handoff already exists. Do not resend.');
      if(noteIds.some(id=>!r.notes.some(n=>n.id===id) || r.attempts.some(a=>a.outcome!=='rejected' && a.noteIds.includes(id))))throw new Error('Notes already pending or admitted. Check chat; do not resend.');
      r.attempts.push({id:requestId,noteIds,outcome:'pending'});
    },assertCurrent);
  }
  outcome(binding:Binding,id:string,version:number,requestId:string,outcome:Outcome,assertCurrent:()=>void): Review {
    if(!['admitted','rejected','unknown'].includes(outcome))throw new Error('Invalid admission outcome.');
    return this.mutate(binding,id,version,r=>{const a=r.attempts.find(a=>a.id===requestId); if(!a || a.outcome!=='pending')throw new Error('No pending handoff.'); a.outcome=outcome;},assertCurrent);
  }
  private quota(extra:number){const size=this.db.prepare('SELECT coalesce(sum(length(CAST(body AS BLOB))),0) AS size FROM reviews').get()!;if(Number(size.size)+extra>128*1024*1024)throw new Error('Artifact store is full. Preserve reviews; ask an operator to archive them.');}
  private mutate(binding:Binding,id:string,version:number,fn:(r:Review)=>void,assertCurrent:()=>void):Review {
    return this.transaction(()=>{assertCurrent();const r=this.get(binding,id);if(r.version!==version)throw new Error('Review changed. Reload before saving; your local notes remain.');const before=Buffer.byteLength(JSON.stringify(r));fn(r);r.version++;this.quota(Math.max(0,Buffer.byteLength(JSON.stringify(r))-before));assertCurrent();this.db.prepare('UPDATE reviews SET body=? WHERE id=?').run(JSON.stringify(r),id);return r;});
  }
  private transaction<T>(fn:()=>T):T {this.db.exec('BEGIN IMMEDIATE');try{const r=fn();this.db.exec('COMMIT');return r;}catch(e){this.db.exec('ROLLBACK');throw e;}}
}
